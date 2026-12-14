import { isInterfaceType, isObjectType, isTypeSubTypeOf, type GraphQLSchema } from 'graphql';
import type { StitchReuseNode, StitchReuseProgram } from '../types.js';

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
            !reuseProgramSatisfiedBy(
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
          !reuseProgramSatisfiedBy(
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
    if (!satisfiedDeep(value, node.children, schema)) {
      return false;
    }
  }
  if (sawTypeConditionedFragment && !sawApplicableSelection) {
    return false;
  }
  return true;
}

export function reuseProgramSatisfiedBy(
  value: Record<string, any> | null | undefined,
  program: StitchReuseProgram,
  schema?: GraphQLSchema,
): boolean {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (program.hasArguments) {
    return false;
  }
  if (program.leafOnly) {
    return leafKeysSatisfied(value, program.topKeys);
  }
  if (program.topKeys.length && !leafKeysSatisfied(value, program.topKeys)) {
    return false;
  }
  return satisfiedDeep(value, program.nodes, schema);
}

export function copyReuseProgram(
  parent: Record<string, any>,
  cached: Record<string, any>,
  program: StitchReuseProgram,
  schema?: GraphQLSchema,
): void {
  if (program.leafOnly) {
    for (const key of program.topKeys) {
      if (parent[key] === undefined && cached[key] !== undefined) {
        parent[key] = cached[key];
      }
    }
    if (cached.__typename != null && parent.__typename == null) {
      parent.__typename = cached.__typename;
    }
    return;
  }
  copyNodes(parent, cached, program.nodes, schema);
}

function copyNodes(
  parent: Record<string, any>,
  cached: Record<string, any>,
  nodes: readonly StitchReuseNode[],
  schema?: GraphQLSchema,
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
          parent[node.key] = cached[node.key];
          continue;
        }
        const pv = parent[node.key];
        const cv = cached[node.key];
        const childProgram: StitchReuseProgram = {
          leafOnly: false,
          topKeys: [],
          hasArguments: false,
          nodes: node.children,
        };
        if (
          pv != null &&
          typeof pv === 'object' &&
          !Array.isArray(pv) &&
          cv != null &&
          typeof cv === 'object' &&
          !Array.isArray(cv)
        ) {
          copyReuseProgram(pv, cv, childProgram, schema);
        } else if (Array.isArray(pv) && Array.isArray(cv) && pv.length === cv.length) {
          for (let i = 0; i < pv.length; i++) {
            if (
              pv[i] != null &&
              typeof pv[i] === 'object' &&
              cv[i] != null &&
              typeof cv[i] === 'object'
            ) {
              copyReuseProgram(pv[i], cv[i], childProgram, schema);
            } else if (pv[i] === undefined && cv[i] !== undefined) {
              pv[i] = cv[i];
            }
          }
        }
      } else if (parent[node.key] === undefined) {
        parent[node.key] = cached[node.key];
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
      copyNodes(parent, cached, node.children, schema);
    }
  }
}
