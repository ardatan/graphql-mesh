import {
  isInterfaceType as isInterfaceTypeImport,
  isObjectType as isObjectTypeImport,
  isTypeSubTypeOf as isTypeSubTypeOfImport,
  type GraphQLSchema,
} from 'graphql';
import type { StitchReuseNode, StitchReuseSelection } from '../types.js';
import { copySharedValue as copySharedValueImport } from './sharedResults.js';

// Capture live ESM bindings once (vitest export-getter tax).
const isInterfaceType = isInterfaceTypeImport;
const isObjectType = isObjectTypeImport;
const isTypeSubTypeOf = isTypeSubTypeOfImport;
const copySharedValue = copySharedValueImport;

/**
 * The reuse checks and copies of `reuseSelection.ts` for selections with a response key that
 * objects can inherit, such as `__proto__` or `toString`, and for results with a custom prototype.
 */
const hasOwn = Object.hasOwn;

function ownValue(record: Record<string, any>, key: string): unknown {
  const value = record[key];
  return value === undefined || hasOwn(record, key) ? value : undefined;
}

/**
 * Write a response key as an own property. `defineProperty` cannot rebind the prototype, so a
 * `__proto__` key stays an ordinary field of `record`.
 */
function setOwn(record: Record<string, any>, key: string, value: unknown): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function leafKeysSatisfied(value: Record<string, any>, keys: readonly string[]): boolean {
  if (!keys.length) {
    return false;
  }
  for (const key of keys) {
    if (ownValue(value, key) === undefined) {
      return false;
    }
  }
  return true;
}

function fragmentApplies(
  schema: GraphQLSchema | undefined,
  value: Record<string, any>,
  typeCondition: string | undefined,
): 'apply' | 'skip' | 'reject' {
  if (typeCondition == null) {
    return 'apply';
  }
  const runtimeName = value.__typename;
  if (runtimeName == null || runtimeName === typeCondition) {
    return 'apply';
  }
  const runtime = schema?.getType(runtimeName);
  const condition = schema?.getType(typeCondition);
  if (
    schema != null &&
    runtime != null &&
    condition != null &&
    isObjectType(runtime) &&
    isTypeSubTypeOf(schema, runtime, condition)
  ) {
    return 'apply';
  }
  if (runtime != null && (isInterfaceType(runtime) || !isObjectType(runtime))) {
    return 'reject';
  }
  return 'skip';
}

export function ownKeysSatisfiedDeep(
  value: Record<string, any>,
  nodes: readonly StitchReuseNode[],
  schema?: GraphQLSchema,
): boolean {
  let sawApplicableSelection = false;
  let sawTypeConditionedFragment = false;
  for (const node of nodes) {
    if (node.kind === 'typename') {
      continue;
    }
    if (node.kind === 'other') {
      return false;
    }
    if (node.kind === 'field') {
      if (node.args) {
        return false;
      }
      sawApplicableSelection = true;
      if (ownValue(value, node.key) === undefined) {
        return false;
      }
      if (node.children == null) {
        continue;
      }
      const child = ownValue(value, node.key);
      if (child == null) {
        continue;
      }
      if (Array.isArray(child)) {
        for (const item of child) {
          if (
            item != null &&
            typeof item === 'object' &&
            !ownKeyReuseSelectionSatisfiedBy(
              item,
              { leafOnly: false, topKeys: [], hasArguments: false, nodes: node.children },
              schema,
            )
          ) {
            return false;
          }
        }
      } else if (typeof child === 'object') {
        if (
          !ownKeyReuseSelectionSatisfiedBy(
            child,
            { leafOnly: false, topKeys: [], hasArguments: false, nodes: node.children },
            schema,
          )
        ) {
          return false;
        }
      } else {
        return false;
      }
      continue;
    }
    if (node.typeCondition) {
      sawTypeConditionedFragment = true;
      const applies = fragmentApplies(schema, value, node.typeCondition);
      if (applies === 'reject') {
        return false;
      }
      if (applies === 'skip') {
        continue;
      }
    }
    sawApplicableSelection = true;
    if (!ownKeysSatisfiedDeep(value, node.children, schema)) {
      return false;
    }
  }
  if (sawTypeConditionedFragment && !sawApplicableSelection) {
    return false;
  }
  return true;
}

export function ownKeyReuseSelectionSatisfiedBy(
  value: Record<string, any> | null | undefined,
  execution: StitchReuseSelection,
  schema?: GraphQLSchema,
): boolean {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (execution.hasArguments) {
    return false;
  }
  if (execution.leafOnly) {
    return leafKeysSatisfied(value, execution.topKeys);
  }
  if (execution.topKeys.length && !leafKeysSatisfied(value, execution.topKeys)) {
    return false;
  }
  return ownKeysSatisfiedDeep(value, execution.nodes, schema);
}

export function copyOwnKeyReuseSelection(
  parent: Record<string, any>,
  cached: Record<string, any>,
  execution: StitchReuseSelection,
  schema?: GraphQLSchema,
): void {
  if (execution.leafOnly) {
    for (const key of execution.topKeys) {
      if (ownValue(parent, key) === undefined && ownValue(cached, key) !== undefined) {
        setOwn(parent, key, cached[key]);
      }
    }
    if (cached.__typename != null && parent.__typename == null) {
      parent.__typename = cached.__typename;
    }
    return;
  }
  copyOwnKeyNodes(parent, cached, execution.nodes, schema, execution.copyNested === true);
}

export function copyOwnKeyNodes(
  parent: Record<string, any>,
  cached: Record<string, any>,
  nodes: readonly StitchReuseNode[],
  schema: GraphQLSchema | undefined,
  copyNested: boolean,
): void {
  for (const node of nodes) {
    if (node.kind === 'typename') {
      if (parent.__typename == null && cached.__typename != null) {
        parent.__typename = cached.__typename;
      }
      continue;
    }
    if (node.kind === 'field') {
      if (node.args || ownValue(cached, node.key) === undefined) {
        continue;
      }
      if (node.children) {
        if (ownValue(parent, node.key) === undefined) {
          setOwn(
            parent,
            node.key,
            copyNested ? copySharedValue(cached[node.key]) : cached[node.key],
          );
          continue;
        }
        const pv = ownValue(parent, node.key);
        const cv = ownValue(cached, node.key);
        if (
          pv != null &&
          typeof pv === 'object' &&
          !Array.isArray(pv) &&
          cv != null &&
          typeof cv === 'object' &&
          !Array.isArray(cv)
        ) {
          copyOwnKeyNodes(pv, cv, node.children, schema, copyNested);
        } else if (Array.isArray(pv) && Array.isArray(cv) && pv.length === cv.length) {
          for (let i = 0; i < pv.length; i++) {
            if (
              pv[i] != null &&
              typeof pv[i] === 'object' &&
              cv[i] != null &&
              typeof cv[i] === 'object'
            ) {
              copyOwnKeyNodes(pv[i], cv[i], node.children, schema, copyNested);
            } else if (pv[i] === undefined && cv[i] !== undefined) {
              pv[i] = copyNested ? copySharedValue(cv[i]) : cv[i];
            }
          }
        }
      } else if (ownValue(parent, node.key) === undefined) {
        setOwn(parent, node.key, copyNested ? copySharedValue(cached[node.key]) : cached[node.key]);
      }
      continue;
    }
    if (node.kind === 'fragment') {
      const typeName = parent.__typename ?? cached.__typename;
      if (node.typeCondition && typeName != null && typeName !== node.typeCondition) {
        const runtime = schema?.getType(typeName);
        const condition = schema?.getType(node.typeCondition);
        if (!(
          schema != null &&
          runtime != null &&
          condition != null &&
          isObjectType(runtime) &&
          isTypeSubTypeOf(schema, runtime, condition)
        )) {
          continue;
        }
      }
      copyOwnKeyNodes(parent, cached, node.children, schema, copyNested);
    }
  }
}
