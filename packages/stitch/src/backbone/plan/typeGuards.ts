import {
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isTypeSubTypeOf,
  type GraphQLObjectType,
  type GraphQLSchema,
} from 'graphql';
import type { AncestorTypeGuard, QueryPlanBuildNode } from '../types.js';

/**
 * Explicit fragment type-condition scope threaded through nested local-node
 * planning without module-level state.
 */
export interface LocalNodeGuardScope {
  /** Field's declared return type at the current depth (before narrowing fragments). */
  declaredTypeName: string;
  /** Enclosing fragment type conditions at the current depth. */
  enclosingTypes?: readonly string[];
  /** Ancestor type guards inherited from fragments at shallower depths. */
  ancestorGuards?: readonly AncestorTypeGuard[];
}

export function enclosingTypeConditionsIntersect(
  schema: GraphQLSchema,
  typeNames: readonly string[],
): boolean {
  let allowed: Set<GraphQLObjectType> | null = null;
  for (const name of typeNames) {
    const t = schema.getType(name);
    if (!t || (!isObjectType(t) && !isAbstractType(t))) {
      return false;
    }
    const concretes = isObjectType(t) ? [t] : schema.getPossibleTypes(t);
    if (allowed == null) {
      allowed = new Set(concretes);
    } else {
      const next = new Set<GraphQLObjectType>();
      for (const c of concretes) {
        if (allowed.has(c)) {
          next.add(c);
        }
      }
      allowed = next;
    }
    if (allowed.size === 0) {
      return false;
    }
  }
  return allowed == null || allowed.size > 0;
}

/**
 * Reduce enclosing fragment type conditions to the minimal sorted set not
 * already implied by `baseTypeName` (or by a narrower condition in the set).
 */
export function computeParentTypeGuard(
  schema: GraphQLSchema,
  baseTypeName: string,
  enclosingTypes: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!enclosingTypes?.length) {
    return undefined;
  }
  const baseType = schema.getType(baseTypeName);
  const candidates = new Set<string>();
  for (const condName of enclosingTypes) {
    if (condName === baseTypeName) {
      continue;
    }
    const condType = schema.getType(condName);
    if (
      baseType &&
      condType &&
      isAbstractType(condType) &&
      (isObjectType(baseType) || isInterfaceType(baseType)) &&
      schema.isSubType(condType, baseType)
    ) {
      continue;
    }
    candidates.add(condName);
  }
  if (candidates.size <= 1) {
    return candidates.size ? [...candidates] : undefined;
  }
  const kept: string[] = [];
  for (const condName of candidates) {
    const condType = schema.getType(condName);
    let impliedByNarrower = false;
    if (condType && isAbstractType(condType)) {
      for (const otherName of candidates) {
        if (otherName === condName) {
          continue;
        }
        const otherType = schema.getType(otherName);
        if (
          otherType &&
          (isObjectType(otherType) || isInterfaceType(otherType)) &&
          schema.isSubType(condType, otherType)
        ) {
          impliedByNarrower = true;
          break;
        }
      }
    }
    if (!impliedByNarrower) {
      kept.push(condName);
    }
  }
  return kept.length ? kept.sort() : undefined;
}

export function concreteMatchesParentTypeGuard(
  schema: GraphQLSchema,
  concreteType: GraphQLObjectType,
  guard: readonly string[] | undefined,
): boolean {
  if (!guard?.length) {
    return true;
  }
  for (const condName of guard) {
    if (condName === concreteType.name) {
      continue;
    }
    const condType = schema.getType(condName);
    if (!condType || !isAbstractType(condType) || !schema.isSubType(condType, concreteType)) {
      return false;
    }
  }
  return true;
}

/**
 * Narrow the current fragment scope when entering an inline fragment or named
 * fragment spread at the same path depth. Returns `null` when the enclosing
 * type conditions have an empty concrete intersection.
 */
export function narrowGuardScope(
  schema: GraphQLSchema,
  scope: LocalNodeGuardScope | undefined,
  parentTypeName: string,
  typeCond: string | undefined,
): LocalNodeGuardScope | null {
  const declaredTypeName = scope?.declaredTypeName ?? parentTypeName;
  const currentEnclosing = scope?.enclosingTypes ?? [];
  if (typeCond == null) {
    return scope ?? { declaredTypeName };
  }
  const nextEnclosing = currentEnclosing.includes(typeCond)
    ? currentEnclosing
    : [...currentEnclosing, typeCond];
  if (!enclosingTypeConditionsIntersect(schema, nextEnclosing)) {
    return null;
  }
  return {
    declaredTypeName,
    enclosingTypes: nextEnclosing,
    ...(scope?.ancestorGuards?.length ? { ancestorGuards: scope.ancestorGuards } : {}),
  };
}

/**
 * Descend across a field from `depth` (`flattenPath.length`) into a child
 * field whose declared return type is `childDeclaredTypeName`. Any narrowing
 * fragment conditions active at `depth` become an {@link AncestorTypeGuard}
 * evaluated against the ancestor at `depth` when executing the child node.
 */
export function descendGuardScope(
  schema: GraphQLSchema,
  scope: LocalNodeGuardScope | undefined,
  parentTypeName: string,
  depth: number,
  childDeclaredTypeName: string,
): LocalNodeGuardScope | undefined {
  const declaredTypeName = scope?.declaredTypeName ?? parentTypeName;
  const depthTypes =
    depth > 0 ? computeParentTypeGuard(schema, declaredTypeName, scope?.enclosingTypes) : undefined;
  const prior = scope?.ancestorGuards;
  if (!depthTypes?.length && !prior?.length) {
    return undefined;
  }
  const ancestorGuards = mergeAncestorTypeGuards(
    prior,
    depthTypes?.length ? [{ depth, types: depthTypes }] : undefined,
  );
  return {
    declaredTypeName: childDeclaredTypeName,
    ...(ancestorGuards?.length ? { ancestorGuards } : {}),
  };
}

export function resolveNodeTypeGuards(
  schema: GraphQLSchema,
  parentTypeName: string,
  scope: LocalNodeGuardScope | undefined,
): {
  parentTypeGuard?: readonly string[];
  ancestorTypeGuards?: readonly AncestorTypeGuard[];
} {
  const parentTypeGuard = computeParentTypeGuard(schema, parentTypeName, scope?.enclosingTypes);
  const ancestorTypeGuards = scope?.ancestorGuards?.length ? scope.ancestorGuards : undefined;
  return {
    ...(parentTypeGuard ? { parentTypeGuard } : {}),
    ...(ancestorTypeGuards ? { ancestorTypeGuards } : {}),
  };
}

export function ancestorTypeGuardsKey(guards: readonly AncestorTypeGuard[] | undefined): string {
  if (!guards?.length) {
    return '';
  }
  return `:anc=${guards.map(g => `${g.depth}:${g.types.join(',')}`).join(';')}`;
}

/**
 * True when every runtime parent that satisfies `stronger` also satisfies
 * `weaker` at the overlapping depths. Used so a narrowly guarded concrete node
 * can absorb abstract selections whose wider ancestor guards it implies.
 *
 * Partial overlaps where neither implies the other return false (both nodes
 * stay; runtime suppression must check selection coverage separately).
 */
export function ancestorTypeGuardsImpliedBy(
  schema: GraphQLSchema,
  stronger: readonly AncestorTypeGuard[] | undefined,
  weaker: readonly AncestorTypeGuard[] | undefined,
): boolean {
  if (!weaker?.length) {
    return true;
  }
  if (!stronger?.length) {
    return false;
  }
  for (const weak of weaker) {
    const strong = stronger.find(g => g.depth === weak.depth);
    if (strong == null) {
      return false;
    }
    for (const weakTypeName of weak.types) {
      if (strong.types.includes(weakTypeName)) {
        continue;
      }
      const weakType = schema.getType(weakTypeName);
      if (weakType == null || !(isObjectType(weakType) || isAbstractType(weakType))) {
        return false;
      }
      let covered = false;
      for (const strongTypeName of strong.types) {
        const strongType = schema.getType(strongTypeName);
        if (
          strongType != null &&
          (isObjectType(strongType) || isAbstractType(strongType)) &&
          isTypeSubTypeOf(schema, strongType, weakType)
        ) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        return false;
      }
    }
  }
  return true;
}

/**
 * True when some runtime ancestor path can satisfy both guard sets at once
 * (non-empty concrete intersection at every shared depth). Used so partially
 * overlapping abstract/concrete nodes still copy abstract selections onto the
 * concrete node for the overlap region.
 */
export function ancestorTypeGuardsCanOverlap(
  schema: GraphQLSchema,
  a: readonly AncestorTypeGuard[] | undefined,
  b: readonly AncestorTypeGuard[] | undefined,
): boolean {
  if (!a?.length || !b?.length) {
    return true;
  }
  const depths = new Set<number>();
  for (const guard of a) {
    depths.add(guard.depth);
  }
  for (const guard of b) {
    depths.add(guard.depth);
  }
  for (const depth of depths) {
    const aGuard = a.find(g => g.depth === depth);
    const bGuard = b.find(g => g.depth === depth);
    const typeNames = [...(aGuard?.types ?? []), ...(bGuard?.types ?? [])];
    if (typeNames.length && !enclosingTypeConditionsIntersect(schema, typeNames)) {
      return false;
    }
  }
  return true;
}

export function typeGuardsKey(
  parentTypeGuard: readonly string[] | undefined,
  ancestorTypeGuards: readonly AncestorTypeGuard[] | undefined,
): string {
  const parentKey = parentTypeGuard?.length ? `:guard=${parentTypeGuard.join(',')}` : '';
  return `${parentKey}${ancestorTypeGuardsKey(ancestorTypeGuards)}`;
}

function mergeAncestorTypeGuards(
  a: readonly AncestorTypeGuard[] | undefined,
  b: readonly AncestorTypeGuard[] | undefined,
): readonly AncestorTypeGuard[] | undefined {
  if (!a?.length) {
    return b?.length ? b : undefined;
  }
  if (!b?.length) {
    return a;
  }
  const byDepth = new Map<number, Set<string>>();
  for (const list of [a, b]) {
    for (const guard of list) {
      let set = byDepth.get(guard.depth);
      if (!set) {
        set = new Set();
        byDepth.set(guard.depth, set);
      }
      for (const t of guard.types) {
        set.add(t);
      }
    }
  }
  return [...byDepth.entries()]
    .sort(([d1], [d2]) => d1 - d2)
    .map(([depth, set]) => ({ depth, types: [...set].sort() }));
}

/**
 * Propagate ancestor guards onto local nodes inside a continuation plan
 * produced for a merged return type.
 */
export function stampAncestorTypeGuardsOnLocalNodes(
  node: QueryPlanBuildNode,
  guards: readonly AncestorTypeGuard[] | undefined,
): QueryPlanBuildNode {
  if (!guards?.length) {
    return node;
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    return {
      ...node,
      nodes: node.nodes.map(child => stampAncestorTypeGuardsOnLocalNodes(child, guards)),
    };
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause
        ? stampAncestorTypeGuardsOnLocalNodes(node.ifClause, guards)
        : undefined,
      elseClause: node.elseClause
        ? stampAncestorTypeGuardsOnLocalNodes(node.elseClause, guards)
        : undefined,
    };
  }
  if (node.kind === 'IslandNode') {
    return {
      ...node,
      ancestorTypeGuards: mergeAncestorTypeGuards(guards, node.ancestorTypeGuards),
      continue: node.continue
        ? stampAncestorTypeGuardsOnLocalNodes(node.continue, guards)
        : undefined,
    };
  }
  if (node.kind === 'FetchNode' && node.resolveToWrite) {
    return {
      ...node,
      ancestorTypeGuards: mergeAncestorTypeGuards(guards, node.ancestorTypeGuards),
      continue: node.continue
        ? stampAncestorTypeGuardsOnLocalNodes(node.continue, guards)
        : undefined,
    };
  }
  if (node.kind === 'BatchFetchNode' && node.resolveToBatch) {
    return {
      ...node,
      ancestorTypeGuards: mergeAncestorTypeGuards(guards, node.ancestorTypeGuards),
      continue: node.continue
        ? stampAncestorTypeGuardsOnLocalNodes(node.continue, guards)
        : undefined,
    };
  }
  if ('continue' in node && node.continue) {
    return {
      ...node,
      continue: stampAncestorTypeGuardsOnLocalNodes(node.continue, guards),
    };
  }
  return node;
}
