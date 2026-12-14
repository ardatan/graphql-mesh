import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { runIfKey } from '../../runIf.js';
import type { QueryPlanBuildNode } from '../../types.js';
import { typeGuardsKey } from '../typeGuards.js';
import { fetchFlattenPaths } from './paths.js';

/**
 * Stable subschema identity for Fetch coalesce/union keys.
 * Named subschemas (federation clones) keep `name` so same-name computed
 * isolation can still union. Unnamed stitch fixtures must not collapse to
 * `''` — products+inventory Product nodes would share `|Product|` and
 * `tryUnionEntityFetches` would drop the products node.
 */
const anonSubschemaIds = new WeakMap<object, string>();

let anonSubschemaSeq = 0;

export function subschemaIdentityKey(subschema: { name?: string | null }): string {
  if (subschema.name) {
    // Prefix named keys so they cannot collide with generated unnamed ids.
    return `named:${subschema.name}`;
  }
  let id = anonSubschemaIds.get(subschema as object);
  if (!id) {
    // Disjoint from explicit names (including a subschema literally named
    // `anon:1` / `named:…`).
    id = `unnamed:${++anonSubschemaSeq}`;
    anonSubschemaIds.set(subschema as object, id);
  }
  return id;
}

/**
 * Object-identity ids for Fetch merge / exact-dedupe grouping. Named
 * `subschemaIdentityKey` collapses same-name clones; seenExact / lift must
 * keep those clones (and distinct runIf gates) separate.
 */
const mergeSubschemaObjectIds = new WeakMap<object, string>();

let mergeSubschemaObjectSeq = 0;

export function subschemaObjectId(subschema: object): string {
  let id = mergeSubschemaObjectIds.get(subschema);
  if (!id) {
    id = `obj:${++mergeSubschemaObjectSeq}`;
    mergeSubschemaObjectIds.set(subschema, id);
  }
  return id;
}

/** Stable fingerprint of client field args for resolveToWrite coalesce keys. */
export function clientFieldArgsIdentity(fieldNode: FieldNode | undefined): string {
  if (!fieldNode?.arguments?.length) {
    return '';
  }
  return JSON.stringify(fieldNode.arguments.map(a => [a.name.value, a.value]));
}

/**
 * Stable identity for coalescing sibling/adjacent Fetches (includes path).
 * Uses subschema object identity + runIf so same-name clones or distinct
 * gates are not dropped by Parallel `seenExact` before entityBatchKey.
 *
 * @internal Exported for resolveToWrite coalesce regressions.
 */
export function coalesceFetchKey(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
): string | null {
  const sub = subschemaObjectId(node.subschema as object);
  const gate = runIfKey(node.runIf);
  const paths = node.flattenPaths;
  if (node.entityTypeName && paths?.length) {
    return `e:${sub}:${node.entityTypeName}:${paths.map(p => p.join('\0')).join('/')}|${gate}`;
  }
  if (node.rootField) {
    const rk = node.rootField.alias?.value ?? node.rootField.name.value;
    let key = `r:${sub}:${rk}|${gate}`;
    // resolveToWrite nodes share the remote root field name but write distinct
    // gateway contracts (response key / args maps / client arg values / path).
    if (node.resolveToWrite) {
      key += `|rtw:${node.resolveToWrite.responseKey}:${node.parentTypeName ?? ''}:${(paths ?? [])
        .map(p => p.join('\0'))
        .join('/')}:${JSON.stringify(node.resolveToWrite.argsFromParent ?? null)}:${JSON.stringify(
        node.resolveToWrite.argsFromFieldArgs ?? null,
      )}:${JSON.stringify(node.resolveToWrite.sourceArgTemplates ?? null)}:${clientFieldArgsIdentity(
        node.resolveToWrite.clientFieldNode,
      )}:${node.resolveToWrite.resultPath ?? ''}:${node.resolveToWrite.operation ?? ''}${typeGuardsKey(node.parentTypeGuard, node.ancestorTypeGuards)}`;
    }
    return key;
  }
  return null;
}

/**
 * Directive fingerprint for Fetch absorb keys. Names alone collide
 * (`@include(if: $a)` vs `$b`); include argument ASTs.
 */
export function directivesIdentity(directives: readonly DirectiveNode[] | undefined): string {
  if (!directives?.length) {
    return '';
  }
  return JSON.stringify(
    directives.map(d => [d.name.value, (d.arguments ?? []).map(a => [a.name.value, a.value])]),
  );
}

export function selectionIdentity(sel: SelectionNode): string {
  if (sel.kind === Kind.FIELD) {
    const args = sel.arguments?.length
      ? JSON.stringify(sel.arguments.map(a => [a.name.value, a.value]))
      : '';
    const dirs = directivesIdentity(sel.directives);
    const nested = sel.selectionSet ? `{${selectionSetKey(sel.selectionSet)}}` : '';
    return `f:${sel.alias?.value ?? ''}:${sel.name.value}:${args}:${dirs}${nested}`;
  }
  if (sel.kind === Kind.INLINE_FRAGMENT) {
    const dirs = directivesIdentity(sel.directives);
    return `i:${sel.typeCondition?.name.value ?? ''}:${dirs}{${selectionSetKey(sel.selectionSet)}}`;
  }
  if (sel.kind === Kind.FRAGMENT_SPREAD) {
    const dirs = directivesIdentity(sel.directives);
    return `s:${sel.name.value}:${dirs}`;
  }
  return '?';
}

export function selectionSetKey(ss: SelectionSetNode): string {
  return ss.selections.map(selectionIdentity).join(',');
}

/**
 * Batch key ignores flatten path - same entity selection across paths on the
 * same Subschema object. Uses object identity so same-name clones with
 * identical selections are not mergeMultiPathFetches'd after union refuse.
 *
 * @internal Exported for same-name clone / Parallel optimizer regressions.
 */
export function entityBatchKey(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
): string | null {
  if (node.rootField || !node.entityTypeName) {
    return null;
  }
  if (!node.flattenPaths?.length) {
    return null;
  }
  return `${subschemaObjectId(node.subschema as object)}|${node.entityTypeName}|${selectionSetKey(node.selectionSet)}|${runIfKey(node.runIf)}`;
}

/**
 * Full compat for multi-path Fetch merge / bySel grouping: subschema object
 * identity, entity type, selection, and gate. `mergeMultiPathFetches` keeps
 * only the first Fetch's subschema/entity — incompatible nodes must not share
 * a group.
 */
export function fetchMergeCompatKey(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
): string | null {
  if (node.rootField || !node.entityTypeName) {
    return null;
  }
  return `${subschemaObjectId(node.subschema as object)}|${node.entityTypeName}|${selectionSetKey(node.selectionSet)}|${runIfKey(node.runIf)}`;
}

/** Same subgraph entity (selection/path ignored) - candidate for field union. */
export function entityTypeKey(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
): string | null {
  if (node.rootField || !node.entityTypeName) {
    return null;
  }
  if (!fetchFlattenPaths(node).length) {
    return null;
  }
  return `${subschemaIdentityKey(node.subschema)}|${node.entityTypeName}|${runIfKey(node.runIf)}`;
}

export function fieldResponseKey(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

export function fieldArgsKey(field: FieldNode): string {
  if (!field.arguments?.length) {
    return '';
  }
  return JSON.stringify(field.arguments.map(a => [a.name.value, a.value]));
}
