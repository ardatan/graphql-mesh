import type { GraphQLError } from 'graphql';
import { collectProjectionFields } from '../plan/projection/collect.js';
import type {
  ProjectionCollectedField,
  ProjectionObjectPlan,
  ProjectionPlan,
} from '../plan/projection/types.js';
import {
  DATA_PREFIX,
  K_ARR,
  K_OBJ,
  quotedKey,
  ResponseTape,
  ResponseWriter,
  type TapeKey,
} from './responseTape.js';
import { createWrittenResult } from './writtenResult.js';

const fieldKeyCache = new WeakMap<object, TapeKey[]>();
const responseKeyPrefixCache = new Map<string, Uint8Array>();
const encoder = new TextEncoder();

function fieldKeys(fields: ProjectionCollectedField[]): TapeKey[] {
  let keys = fieldKeyCache.get(fields);
  if (!keys) {
    keys = fields.map(f => quotedKey(f.responseKey));
    fieldKeyCache.set(fields, keys);
  }
  return keys;
}

function responseKeyPrefix(responseKey: string): Uint8Array {
  let prefix = responseKeyPrefixCache.get(responseKey);
  if (!prefix) {
    prefix = encoder.encode(',' + JSON.stringify(responseKey) + ':');
    responseKeyPrefixCache.set(responseKey, prefix);
  }
  return prefix;
}

type WriteCtx = {
  tape: ResponseTape;
  writer: ResponseWriter;
  variableValues: Record<string, any>;
  variableDefaults?: Record<string, any>;
  missedNonNullField: boolean;
};

function writeValue(
  ctx: WriteCtx,
  view: number,
  field: ProjectionCollectedField,
  path: (string | number)[] | null,
): boolean {
  const { tape, writer } = ctx;
  if (view === -1 || tape.isNull(view)) {
    writer.null();
    if (field.meta.isNonNull) {
      if (!path) {
        ctx.missedNonNullField = true;
      }
      return false;
    }
    return true;
  }
  if (!field.childrenByType && !field.abstractChildren) {
    if (!tape.isScalar(view)) {
      // Unexpected composite without children: copy bytes as-is.
      tape.copyTo(writer, view);
      return true;
    }
    if (field.meta.isNonNull && tape.isNull(view)) {
      writer.null();
      if (!path) {
        ctx.missedNonNullField = true;
      }
      return false;
    }
    tape.copyTo(writer, view);
    return true;
  }
  const kind = tape.kind(view);
  if (kind === K_ARR) {
    return writeList(ctx, view, field, path);
  }
  if (kind === K_OBJ) {
    const typeName =
      tape.typename(tape.get(view, quotedKey('__typename'))) ??
      field.meta.namedTypeName ??
      Object.keys(field.childrenByType ?? {})[0];
    if (!typeName) {
      writer.null();
      return false;
    }
    const childPlan =
      field.childrenByType?.[typeName] ??
      field.childrenByType?.[Object.keys(field.childrenByType)[0]!] ??
      field.abstractChildren;
    if (!childPlan) {
      writer.null();
      return false;
    }
    return writeObject(ctx, view, childPlan, path);
  }
  tape.copyTo(writer, view);
  return true;
}

function writeList(
  ctx: WriteCtx,
  list: number,
  field: ProjectionCollectedField,
  path: (string | number)[] | null,
): boolean {
  const { tape, writer } = ctx;
  writer.byte(91);
  let first = true;
  let index = 0;
  let ok = true;
  for (let item = tape.firstItem(list); item !== -1; item = tape.nextItem(list, item), index++) {
    const value = tape.isMerged(list) ? tape.itemOf(list, index) : item;
    if (!first) {
      writer.byte(44);
    }
    first = false;
    const itemPath = path ? [...path, index] : null;
    if (!writeValue(ctx, value, field, itemPath)) {
      ok = false;
      if (field.meta.listItemNullable[0] === false) {
        return false;
      }
    }
  }
  writer.byte(93);
  return ok;
}

function writeObject(
  ctx: WriteCtx,
  view: number,
  plan: ProjectionObjectPlan,
  path: (string | number)[] | null,
): boolean {
  const { tape, writer } = ctx;
  const fields = collectProjectionFields(plan, ctx.variableValues, ctx.variableDefaults);
  const merged = tape.isMerged(view);
  const index = merged ? tape.resolve(view, fieldKeys(fields)) : -1;
  const cursors = merged ? -1 : tape.openCursors(view);
  writer.byte(123);
  let first = true;
  let runFirst = -1;
  let runLast = -1;
  let ok = true;
  const typeName = tape.typename(tape.get(view, quotedKey('__typename'))) ?? plan.typeName;

  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    const value =
      field.fieldName === '__typename'
        ? -1
        : merged
          ? tape.resolved(index + i)
          : tape.memberAt(view, quotedKey(field.responseKey), cursors);

    if (
      field.fieldName !== '__typename' &&
      value !== -1 &&
      !field.childrenByType &&
      !field.abstractChildren &&
      tape.isScalar(value) &&
      !(field.meta.isNonNull && tape.isNull(value))
    ) {
      if (runLast !== -1 && tape.follows(runLast, value)) {
        runLast = value;
        continue;
      }
      if (runFirst !== -1) {
        tape.copyMembers(writer, runFirst, runLast);
      }
      if (!first) {
        writer.byte(44);
      }
      first = false;
      runFirst = runLast = value;
      continue;
    }

    if (runFirst !== -1) {
      tape.copyMembers(writer, runFirst, runLast);
      runFirst = runLast = -1;
    }
    writer.bytes(responseKeyPrefix(field.responseKey), first ? 1 : 0);
    first = false;

    if (field.fieldName === '__typename') {
      writer.string(typeName);
      continue;
    }
    const fieldPath = path ? [...path, field.responseKey] : null;
    if (!writeValue(ctx, value, field, fieldPath)) {
      ok = false;
      if (field.meta.isNonNull) {
        if (cursors !== -1) {
          tape.closeCursors(cursors);
        }
        if (index !== -1) {
          tape.closeIndex(index);
        }
        return false;
      }
    }
  }
  if (runFirst !== -1) {
    tape.copyMembers(writer, runFirst, runLast);
  }
  writer.byte(125);
  if (cursors !== -1) {
    tape.closeCursors(cursors);
  }
  if (index !== -1) {
    tape.closeIndex(index);
  }
  return ok;
}

const tapePool: ResponseTape[] = [];
const writerPool: ResponseWriter[] = [];

function releaseToPool<T extends { reset(): void }>(pool: T[], item: T) {
  if (pool.length < 64) {
    item.reset();
    pool.push(item);
  }
}

export function acquireTape(): ResponseTape {
  return tapePool.pop() ?? new ResponseTape();
}

export function releaseTape(tape: ResponseTape) {
  releaseToPool(tapePool, tape);
}

/**
 * Write `{"data":...}` from the tape root using the plan projection, then wrap
 * as a written execution result.
 */
export function writeResponseFromTape(
  tape: ResponseTape,
  tapeRoot: number,
  projection: ProjectionPlan,
  variableValues: Record<string, any>,
  variableDefaults: Record<string, any> | undefined,
  errors: readonly GraphQLError[],
): ExecutionResultLike {
  const writer = writerPool.pop() ?? new ResponseWriter();
  const ctx: WriteCtx = {
    tape,
    writer,
    variableValues,
    variableDefaults,
    missedNonNullField: false,
  };
  writer.bytes(DATA_PREFIX);
  writeObject(ctx, tapeRoot, projection.root, null);
  if (ctx.missedNonNullField) {
    writer.reset();
    ctx.missedNonNullField = false;
    writer.bytes(DATA_PREFIX);
    writeObject(ctx, tapeRoot, projection.root, []);
  }
  writer.byte(125);
  const response = writer.take();
  releaseToPool(writerPool, writer);
  releaseTape(tape);
  return createWrittenResult(response, errors.length ? errors : undefined);
}

type ExecutionResultLike = ReturnType<typeof createWrittenResult>;
