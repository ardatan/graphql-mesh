import { Kind, type DocumentNode, type GraphQLSchema } from 'graphql';
import { getRawResponseBytes, textDecoder } from '@graphql-tools/executor-common';
import type { ExecutionResult } from '@graphql-tools/utils';
import { getStitchingInfo } from '../../getStitchingInfo.js';
import type { StitchPlan } from '../types.js';
import { compileRawForwardPlan, rawForwardDocument } from './plan.js';
import { verifyRawForwardBody, type ObjectPlanNode } from './verifier.js';

export interface RawForwardFetch {
  document: DocumentNode;
  shape: ObjectPlanNode;
}
const plans = new WeakMap<StitchPlan, RawForwardFetch | null>();

export function rawForwardFetch(schema: GraphQLSchema, plan: StitchPlan) {
  // A root Fetch with a continuation still needs other subgraph work.
  const hop = plan.root;
  if (
    hop.kind !== 'Fetch' ||
    hop.continue ||
    !hop.rootField ||
    !hop.document ||
    hop.subschema.transforms?.length ||
    plan.publish
  )
    return;
  let fetch = plans.get(plan);
  if (fetch === undefined) {
    const candidate = compileRawForwardPlan(
      { schema, stitching: getStitchingInfo(schema) },
      {
        kind: Kind.DOCUMENT,
        definitions: [plan.operation, ...Object.values(plan.fragments)],
      },
    );
    const document = candidate && rawForwardDocument(schema, candidate, hop.document);
    fetch = document ? { document, shape: candidate.root } : null;
    plans.set(plan, fetch);
  }
  return fetch ?? undefined;
}

export function verifiedResult(shape: ObjectPlanNode, result: ExecutionResult) {
  const bytes = getRawResponseBytes(result);
  if (bytes && verifyRawForwardBody(shape, bytes)) return createRawForwardResult(result, bytes);
  return undefined;
}
const forwarded = new WeakSet<ExecutionResult>();
export function isRawForwardResult(result: ExecutionResult) {
  return forwarded.has(result);
}

// The response body. Still reads as the JSON text when something treats it as a string.
class RawForwardBody extends Uint8Array {
  override toString(): string {
    return textDecoder.decode(this);
  }
}

/**
 * The result of the client operation. `stringify` (the serializer hook of
 * GraphQL Yoga) returns the subgraph bytes while nobody has read or changed
 * the result; `data` parses on first read and from then on the result
 * serializes like any other.
 */
function createRawForwardResult(rawResult: ExecutionResult, rawBody: Uint8Array): ExecutionResult {
  let body: Uint8Array | undefined = new RawForwardBody(
    rawBody.buffer as ArrayBuffer,
    rawBody.byteOffset,
    rawBody.byteLength,
  );
  const result: ExecutionResult = {};
  function settle(data: any) {
    body = undefined;
    Object.defineProperty(result, 'data', {
      value: data,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return data;
  }
  const readData = () => settle(rawResult.data);
  Object.defineProperty(result, 'data', {
    enumerable: true,
    configurable: true,
    get: readData,
    set: settle,
  });
  Object.defineProperty(result, 'stringify', {
    enumerable: false,
    configurable: true,
    writable: true,
    value(target: ExecutionResult) {
      if (
        body &&
        target === result &&
        result.errors === undefined &&
        result.extensions === undefined
      ) {
        // Plugins can delete or redefine data without invoking the setter.
        // Check the getter without reading it or allocating a list of keys.
        const data = Object.getOwnPropertyDescriptor(result, 'data');
        if (data?.enumerable && data.get === readData) {
          for (const key in result) {
            if (key !== 'data') return JSON.stringify(target);
          }
          return body;
        }
      }
      return JSON.stringify(target);
    },
  });
  forwarded.add(result);
  return result;
}
