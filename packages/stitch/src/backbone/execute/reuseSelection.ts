import {
  isInterfaceType as isInterfaceTypeImport,
  isObjectType as isObjectTypeImport,
  isTypeSubTypeOf as isTypeSubTypeOfImport,
  type GraphQLSchema,
} from 'graphql';
import type { StitchReuseNode, StitchReuseSelection } from '../types.js';
import {
  copyOwnKeyNodes as copyOwnKeyNodesImport,
  copyOwnKeyReuseSelection as copyOwnKeyReuseSelectionImport,
  ownKeyReuseSelectionSatisfiedBy as ownKeyReuseSelectionSatisfiedByImport,
  ownKeysSatisfiedDeep as ownKeysSatisfiedDeepImport,
} from './reuseOwnKeys.js';
import { copySharedValue as copySharedValueImport } from './sharedResults.js';

// Capture live ESM bindings once (vitest export-getter tax).
const isInterfaceType = isInterfaceTypeImport;
const isObjectType = isObjectTypeImport;
const isTypeSubTypeOf = isTypeSubTypeOfImport;
const copyOwnKeyReuseSelection = copyOwnKeyReuseSelectionImport;
const ownKeyReuseSelectionSatisfiedBy = ownKeyReuseSelectionSatisfiedByImport;
const copyOwnKeyNodes = copyOwnKeyNodesImport;
const ownKeysSatisfiedDeep = ownKeysSatisfiedDeepImport;
const copySharedValue = copySharedValueImport;

const getPrototypeOf = Object.getPrototypeOf;
const objectPrototype = Object.prototype;

/** Whether `record` can only inherit the properties of `Object.prototype`. */
function hasPlainPrototype(record: Record<string, any>): boolean {
  const proto = getPrototypeOf(record);
  return proto === null || proto === objectPrototype;
}

function childSatisfied(
  child: Record<string, any>,
  nodes: readonly StitchReuseNode[],
  schema: GraphQLSchema | undefined,
): boolean {
  return hasPlainPrototype(child)
    ? satisfiedDeep(child, nodes, schema)
    : ownKeysSatisfiedDeep(child, nodes, schema);
}

function copyChild(
  parent: Record<string, any>,
  cached: Record<string, any>,
  nodes: readonly StitchReuseNode[],
  schema: GraphQLSchema | undefined,
  copyNested: boolean,
): void {
  if (hasPlainPrototype(parent) && hasPlainPrototype(cached)) {
    copyNodes(parent, cached, nodes, schema, copyNested);
  } else {
    copyOwnKeyNodes(parent, cached, nodes, schema, copyNested);
  }
}

function leafKeysSatisfied(value: Record<string, any>, keys: readonly string[]): boolean {
  if (!keys.length) {
    return false;
  }
  for (const key of keys) {
    if (value[key] === undefined) {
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

function satisfiedDeep(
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
      if (value[node.key] === undefined) {
        return false;
      }
      if (node.children == null) {
        continue;
      }
      const child = value[node.key];
      if (child == null) {
        continue;
      }
      if (Array.isArray(child)) {
        for (const item of child) {
          if (
            item != null &&
            typeof item === 'object' &&
            (Array.isArray(item) || !childSatisfied(item, node.children, schema))
          ) {
            return false;
          }
        }
      } else if (typeof child === 'object') {
        if (!childSatisfied(child, node.children, schema)) {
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
    if (!satisfiedDeep(value, node.children, schema)) {
      return false;
    }
  }
  if (sawTypeConditionedFragment && !sawApplicableSelection) {
    return false;
  }
  return true;
}

export function reuseSelectionSatisfiedBy(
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
  if (execution.plainKeys !== true || !hasPlainPrototype(value)) {
    return ownKeyReuseSelectionSatisfiedBy(value, execution, schema);
  }
  if (execution.leafOnly) {
    return leafKeysSatisfied(value, execution.topKeys);
  }
  return satisfiedDeep(value, execution.nodes, schema);
}

export function copyReuseSelection(
  parent: Record<string, any>,
  cached: Record<string, any>,
  execution: StitchReuseSelection,
  schema?: GraphQLSchema,
): void {
  if (execution.plainKeys !== true || !hasPlainPrototype(parent) || !hasPlainPrototype(cached)) {
    copyOwnKeyReuseSelection(parent, cached, execution, schema);
    return;
  }
  if (execution.leafOnly) {
    for (const key of execution.topKeys) {
      if (parent[key] === undefined && cached[key] !== undefined) {
        parent[key] = cached[key];
      }
    }
    if (cached.__typename != null && parent.__typename == null) {
      parent.__typename = cached.__typename;
    }
    return;
  }
  copyNodes(parent, cached, execution.nodes, schema, execution.copyNested === true);
}

function copyNodes(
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
      if (node.args || cached[node.key] === undefined) {
        continue;
      }
      if (node.children) {
        if (parent[node.key] === undefined) {
          parent[node.key] = copyNested ? copySharedValue(cached[node.key]) : cached[node.key];
          continue;
        }
        const pv = parent[node.key];
        const cv = cached[node.key];
        if (
          pv != null &&
          typeof pv === 'object' &&
          !Array.isArray(pv) &&
          cv != null &&
          typeof cv === 'object' &&
          !Array.isArray(cv)
        ) {
          copyChild(pv, cv, node.children, schema, copyNested);
        } else if (Array.isArray(pv) && Array.isArray(cv) && pv.length === cv.length) {
          for (let i = 0; i < pv.length; i++) {
            if (
              pv[i] != null &&
              typeof pv[i] === 'object' &&
              cv[i] != null &&
              typeof cv[i] === 'object'
            ) {
              copyChild(pv[i], cv[i], node.children, schema, copyNested);
            } else if (pv[i] === undefined && cv[i] !== undefined) {
              pv[i] = copyNested ? copySharedValue(cv[i]) : cv[i];
            }
          }
        }
      } else if (parent[node.key] === undefined) {
        parent[node.key] = copyNested ? copySharedValue(cached[node.key]) : cached[node.key];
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
      copyNodes(parent, cached, node.children, schema, copyNested);
    }
  }
}
