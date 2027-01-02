import {
  GraphQLError,
  Kind,
  responsePathAsArray,
  type FieldNode,
  type GraphQLResolveInfo,
  type SelectionNode,
} from 'graphql';
import { isDangerousObjectKey, relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import { createDeferredPromise, fakePromise } from '@whatwg-node/promise-helpers';
import {
  getDelegatedClientKeys as getDelegatedClientKeysImport,
  getStoredResponseKey as getStoredResponseKeyImport,
  toClientError as toClientErrorImport,
  toStoredPath as toStoredPathImport,
} from './clientKeys/delegatedClientKeys.js';
import type { ClientKeyClashes } from './clientKeys/isolateClientKeys.js';
import { setOwnProp } from './isPrototypePollutingKey.js';
import {
  annotateExternalObject as annotateExternalObjectImport,
  isExternalObject as isExternalObjectImport,
} from './mergeFields.js';
import { RECEIVER_SYMBOL as RECEIVER_SYMBOL_IMPORT } from './symbols.js';
import { type DelegationContext } from './types.js';

// Capture live ESM bindings once (vitest / Vite module-runner export-getter tax).
const getDelegatedClientKeys = getDelegatedClientKeysImport;
const getStoredResponseKey = getStoredResponseKeyImport;
const toClientError = toClientErrorImport;
const toStoredPath = toStoredPathImport;
const annotateExternalObject = annotateExternalObjectImport;
const isExternalObject = isExternalObjectImport;
const RECEIVER_SYMBOL = RECEIVER_SYMBOL_IMPORT;

type Patch = {
  path?: ReadonlyArray<string | number>;
  data?: Record<string, any> | null;
  items?: ReadonlyArray<any> | null;
  errors?: ExecutionResult['errors'];
  /** incrementalSpec v0.2: id of a prior `pending` entry */
  id?: string | number;
  /** incrementalSpec v0.2: path segments under the pending path */
  subPath?: ReadonlyArray<string | number>;
};

type PendingEntry = {
  id: string | number;
  path?: ReadonlyArray<string | number>;
};

/**
 * Consumes an incremental-delivery stream from a defer-capable subgraph and
 * exposes missing fields to `defaultMergedResolver` as they arrive in patches.
 *
 * Prefers raw `incremental` parts (passthrough). Also tolerates accumulated
 * HTTP snapshots (`mergeIncremental: true`) by only filling keys that are
 * still missing, so re-walking the initial payload stays cheap.
 */
export class IncrementalReceiver {
  private readonly fieldName: string;
  private readonly initialPathLength: number;
  private readonly waiters = new Map<
    string,
    Array<ReturnType<typeof createDeferredPromise<any>>>
  >();

  /** Field waiters keyed by parent object identity (batch-safe). */
  private readonly fieldWaiters: Array<{
    parent: Record<string, any>;
    key: string;
    deferred: ReturnType<typeof createDeferredPromise<any>>;
  }> = [];

  /** List-item waiters keyed by the list object streamList is reading. */
  private readonly listWaiters: Array<{
    list: any[];
    index: number;
    deferred: ReturnType<typeof createDeferredPromise<any>>;
  }> = [];

  /** Relocated copies that must receive the same patches as the original. */
  private readonly copies = new WeakMap<object, object[]>();

  /** incrementalSpec v0.2 pending id → absolute path */
  private readonly pendingPaths = new Map<string | number, ReadonlyArray<string | number>>();

  private rootObject: Record<string, any> | null = null;
  private finished = false;
  private readonly streamedFields = new Set<string>();

  /** The operation was cancelled, so missing fields must not be fetched again. */
  aborted = false;

  constructor(private readonly delegationContext: DelegationContext<any>) {
    this.fieldName = delegationContext.fieldName;
    const info = delegationContext.info;
    this.initialPathLength = info?.path ? responsePathAsArray(info.path).length : 0;
    collectStreamedFields(info?.fieldNodes, info?.fragments, this.streamedFields, new Set());
  }

  isStreamedField(responseKey: string): boolean {
    return this.streamedFields.has(responseKey);
  }

  attachTo(value: any): void {
    if (value == null || typeof value !== 'object') {
      return;
    }
    this.rootObject = value;
    attachReceiver(value, this, this.delegationContext);
  }

  /**
   * Continue reading the subgraph stream in the background, merging patches
   * into the attached external object and resolving any waiters.
   */
  start(iterable: AsyncIterable<ExecutionResult>): void {
    // Floating on purpose: patches resolve waiters; finish()/fail() end consume.
    void this.consume(iterable).catch(() => {
      // consume already handles AbortError / fail; this guards against races.
    });
  }

  /**
   * Apply one incremental-delivery chunk (initial data updates and/or patches).
   */
  handleChunk(result: ExecutionResult): void {
    // incrementalSpec v0.2: record pending id → path before applying patches.
    const pending = (result as { pending?: ReadonlyArray<PendingEntry> })?.pending;
    if (pending?.length) {
      for (const entry of pending) {
        if (entry?.id != null && entry.path != null) {
          this.pendingPaths.set(entry.id, entry.path);
        }
      }
    }

    if (result?.incremental?.length) {
      for (const patch of result.incremental) {
        this.applyPatch(this.resolvePatchPath(patch as Patch));
      }
      // Prefer explicit patches when present; skip full-snapshot re-merge.
      return;
    }
    if (result?.data && this.rootObject) {
      const rootData = result.data[this.fieldName];
      if (rootData != null && typeof rootData === 'object') {
        this.mergeInto(this.rootObject, [], rootData);
      }
    }
  }

  /**
   * Resolve incrementalSpec v0.2 `id` (+ optional `subPath`) to a concrete path.
   * Patches with an unknown id are marked so applyPatch skips root merge.
   * Path-based (v0.1) patches are returned unchanged.
   */
  private resolvePatchPath(patch: Patch): Patch & { _unknownId?: boolean } {
    if (patch.id == null) {
      return patch;
    }
    const pendingPath = this.pendingPaths.get(patch.id);
    if (pendingPath == null) {
      return { ...patch, _unknownId: true };
    }
    const path = [...pendingPath, ...(patch.subPath ?? [])];
    return { ...patch, path };
  }

  /** Mark the stream finished and release any remaining waiters. */
  finish(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    for (const waiters of this.waiters.values()) {
      for (const waiter of waiters) {
        waiter.resolve(undefined);
      }
    }
    this.waiters.clear();
    for (const { deferred } of this.fieldWaiters) {
      deferred.resolve(undefined);
    }
    this.fieldWaiters.length = 0;
    this.releaseListWaiters(undefined);
  }

  /**
   * A batched error relocation copies an object so each caller can keep its own
   * error path. Later patches still land on the original, so the copy is
   * registered here and receives the same writes.
   */
  /** True while later patches can still fill missing fields and stream items. */
  isOpen(): boolean {
    return !this.finished;
  }

  registerCopy(original: object, copy: object): void {
    if (original === copy) {
      return;
    }
    const existing = this.copies.get(original);
    if (existing == null) {
      this.copies.set(original, [copy]);
    } else if (!existing.includes(copy)) {
      existing.push(copy);
    }
  }

  private async consume(iterable: AsyncIterable<ExecutionResult>): Promise<void> {
    try {
      for await (const result of iterable) {
        this.handleChunk(result);
        if (result?.hasNext === false) {
          break;
        }
      }
      this.finish();
    } catch (err) {
      // Operation abort / upstream cancel is expected while patches are still
      // streaming; release waiters without surfacing. Other failures reject
      // pending field waiters so resolvers can report the error.
      if ((err as { name?: string })?.name === 'AbortError') {
        this.aborted = true;
        this.finish();
        return;
      }
      this.fail(err);
    }
  }

  /**
   * End the stream and resolve remaining waiters with `err` as a field value
   * (GraphQL-tools Error-as-value pattern — not Promise rejection).
   */
  private fail(err: unknown): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    const error =
      err instanceof Error
        ? err
        : new GraphQLError(err == null ? 'Incremental stream failed' : String(err));
    for (const waiters of this.waiters.values()) {
      for (const waiter of waiters) {
        waiter.resolve(error);
      }
    }
    this.waiters.clear();
    for (const { deferred } of this.fieldWaiters) {
      deferred.resolve(error);
    }
    this.fieldWaiters.length = 0;
    this.releaseListWaiters(error);
  }

  /**
   * Wait until `info`'s field is present on the external object (filled by a
   * deferred patch) or the stream ends.
   *
   * Prefer {@link requestField} from `defaultMergedResolver` — path-relative
   * waits break when batch-delegate splits a list-of-lists result.
   */
  request(info: GraphQLResolveInfo): Promise<any> {
    const relPath = this.storedPath(info);
    return this.waitForPath(relPath);
  }

  /** Path of `info`'s field below the root object, as the subgraph response has it. */
  private storedPath(info: GraphQLResolveInfo): ReadonlyArray<string | number> {
    const relPath = responsePathAsArray(info.path).slice(this.initialPathLength);
    const clientKeys = getDelegatedClientKeys(info);
    return clientKeys == null
      ? relPath
      : toStoredPath(this.rootObject, relPath, getStoredResponseKey(info), clientKeys);
  }

  /**
   * Wait until `parent[responseKey]` is set by a patch (or the stream ends).
   * Uses object identity so it works after batch-delegate splits nested lists.
   */
  requestField(parent: Record<string, any>, responseKey: string): Promise<any> {
    const target = incrementalTarget(parent);
    if (
      (Object.prototype.hasOwnProperty.call(target, responseKey) &&
        target[responseKey] !== undefined) ||
      this.finished
    ) {
      return fakePromise(target[responseKey]);
    }
    const deferred = createDeferredPromise<any>();
    this.fieldWaiters.push({ parent: target, key: responseKey, deferred });
    return deferred.promise;
  }

  /**
   * Resolve a `@stream` list of `parent`. The list itself can be part of a
   * deferred patch, so wait for it before waiting for its items.
   */
  requestList(
    parent: Record<string, any>,
    responseKey: string,
    _info: GraphQLResolveInfo,
  ): Promise<any> {
    return this.requestField(parent, responseKey).then(value =>
      Array.isArray(value) ? this.streamList(value) : value,
    );
  }

  /**
   * Yield list items as they arrive from subgraph `@stream` patches.
   * Used when a nested list is streamed under a non-list delegated field
   * (return type is an object, so delegateToSchema cannot use the root-list
   * AsyncIterable path). The list is read by identity, because a batched load
   * clears the shared path and the batch root is not the caller's object.
   */
  async *streamList(list: any[]): AsyncGenerator<any> {
    let index = 0;

    while (true) {
      if (index < list.length && list[index] !== undefined) {
        yield list[index];
        index++;
        continue;
      }

      if (this.finished) {
        while (index < list.length) {
          if (list[index] !== undefined) {
            yield list[index];
          }
          index++;
        }
        return;
      }

      const value = await this.waitForListItem(list, index);
      if (value === undefined) {
        continue;
      }
      yield value;
      index++;
    }
  }

  private waitForListItem(list: any[], index: number): Promise<any> {
    if ((index < list.length && list[index] !== undefined) || this.finished) {
      return fakePromise(list[index]);
    }
    const deferred = createDeferredPromise<any>();
    this.listWaiters.push({ list, index, deferred });
    return deferred.promise;
  }

  private notifyListItem(list: any[], index: number, value: any): void {
    for (let i = this.listWaiters.length - 1; i >= 0; i--) {
      const waiter = this.listWaiters[i]!;
      if (waiter.list === list && waiter.index === index) {
        waiter.deferred.resolve(value);
        this.listWaiters.splice(i, 1);
      }
    }
    const copies = this.copies.get(list);
    if (copies == null) {
      return;
    }
    for (const copy of copies) {
      if (Array.isArray(copy)) {
        setOwnProp(copy, index, value);
        this.notifyListItem(copy, index, value);
      }
    }
  }

  private releaseListWaiters(value: any): void {
    for (const { deferred } of this.listWaiters) {
      deferred.resolve(value);
    }
    this.listWaiters.length = 0;
  }

  private waitForPath(relPath: ReadonlyArray<string | number>): Promise<any> {
    const key = pathKey(relPath);

    // Own-properties set to `undefined` (visitResult placeholders) are still
    // missing - wait for a real patch value.
    if (hasDefinedValue(this.rootObject, relPath) || this.finished) {
      return fakePromise(getAtPath(this.rootObject, relPath));
    }

    const deferred = createDeferredPromise<any>();
    let list = this.waiters.get(key);
    if (!list) {
      list = [];
      this.waiters.set(key, list);
    }
    list.push(deferred);
    return deferred.promise;
  }

  /**
   * A streamed item can fail after the initial payload. The patch then carries
   * `items: [null]` and an error whose path ends at that list index.
   */
  private applyItemErrors(
    list: any[],
    listPath: ReadonlyArray<string | number>,
    startIndex: number,
    count: number,
    errors: Patch['errors'],
  ): void {
    if (!errors?.length) {
      return;
    }
    for (const error of errors) {
      if (!error.path?.length) {
        continue;
      }
      let path = error.path;
      if (path[0] === this.fieldName) {
        path = path.slice(1);
      }
      if (path.length < listPath.length + 1) {
        continue;
      }
      let matches = true;
      for (let i = 0; i < listPath.length; i++) {
        if (path[i] !== listPath[i]) {
          matches = false;
          break;
        }
      }
      const itemIndex = path[listPath.length];
      if (
        !matches ||
        typeof itemIndex !== 'number' ||
        itemIndex < startIndex ||
        itemIndex >= startIndex + count
      ) {
        continue;
      }
      const clientError = this.toClientError(error as GraphQLError);
      if (list[itemIndex] == null) {
        this.writeListItem(list, itemIndex, clientError, false);
        continue;
      }
      // The item stayed an object. A nullable field inside it can still have failed.
      if (path.length > listPath.length + 1 && typeof list[itemIndex] === 'object') {
        this.applyDescendantError(list[itemIndex], path.slice(listPath.length + 1), clientError);
      }
    }
  }

  private applyDescendantError(
    item: Record<string, any>,
    relativePath: ReadonlyArray<string | number>,
    error: GraphQLError,
  ): void {
    let cursor: any = item;
    for (let i = 0; i < relativePath.length - 1; i++) {
      const segment = relativePath[i]!;
      if (cursor == null || typeof cursor !== 'object') {
        return;
      }
      // `constructor` and `prototype` are valid response keys. Only `__proto__`
      // can walk onto Object.prototype, and only an own property is followed.
      if (segment === '__proto__') {
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(cursor, segment)) {
        return;
      }
      cursor = cursor[segment];
    }
    const leaf = relativePath[relativePath.length - 1];
    if (cursor == null || typeof cursor !== 'object' || leaf == null) {
      return;
    }
    if (leaf === '__proto__') {
      return;
    }
    if (
      (leaf === 'constructor' || leaf === 'prototype') &&
      !Object.prototype.hasOwnProperty.call(cursor, leaf)
    ) {
      return;
    }
    if (cursor[leaf] == null) {
      this.writeOwn(cursor, leaf, error);
    }
  }

  private writeListItem(list: any[], index: number, value: any, notify = true): void {
    setOwnProp(list, index, value);
    if (notify) {
      this.notifyListItem(list, index, value);
    }
  }

  private writeOwn(target: Record<string | number, any>, key: string | number, value: any): void {
    setOwnProp(target, key, value);
    const copies = this.copies.get(target);
    if (copies == null) {
      return;
    }
    for (const copy of copies) {
      setOwnProp(copy, key, value);
      if (typeof key === 'string') {
        this.notifyField(copy as Record<string, any>, key, value);
      }
    }
  }

  private applyPatch(patch: Patch & { _unknownId?: boolean }): void {
    if (!this.rootObject) {
      return;
    }
    // Unknown v0.2 ids must not merge at the receiver root.
    if (patch._unknownId) {
      return;
    }
    const rawPath = patch.path ?? [];
    // Subgraph paths are rooted at the delegated field name
    const relPath =
      rawPath.length > 0 && rawPath[0] === this.fieldName ? rawPath.slice(1) : rawPath;

    if (patch.items != null) {
      const listPath = relPath.slice(0, -1);
      const index = relPath[relPath.length - 1];
      if (typeof index !== 'number') {
        return;
      }
      const listField = listPath[listPath.length - 1];
      if (typeof listField === 'string') {
        this.streamedFields.add(listField);
      }
      let parent = listPath.length === 0 ? this.rootObject : getAtPath(this.rootObject, listPath);
      if (!Array.isArray(parent)) {
        // Root-list streams attach the receiver to the array itself; path after
        // stripping the delegated field name is just the index (listPath empty).
        if (listPath.length === 0) {
          return;
        }
        // Ensure the list exists so nested @stream patches can land before
        // the initial payload materialised an array at this path.
        parent = [];
        let cursor: any = this.rootObject;
        for (let i = 0; i < listPath.length - 1; i++) {
          const segment = listPath[i]!;
          if (typeof segment === 'string' && isDangerousObjectKey(segment)) {
            return;
          }
          if (cursor[segment] == null || typeof cursor[segment] !== 'object') {
            this.writeOwn(cursor, segment, typeof listPath[i + 1] === 'number' ? [] : {});
          }
          cursor = cursor[segment];
        }
        const lastSegment = listPath[listPath.length - 1]!;
        if (typeof lastSegment === 'string' && isDangerousObjectKey(lastSegment)) {
          return;
        }
        if (typeof lastSegment === 'string') {
          this.streamedFields.add(lastSegment);
        }
        this.writeOwn(cursor, lastSegment, parent);
        this.notifyField(cursor, String(lastSegment), parent);
      }
      for (let i = 0; i < patch.items.length; i++) {
        const item = patch.items[i];
        if (item != null && typeof item === 'object' && !(item instanceof Error)) {
          attachReceiver(item, this, this.delegationContext);
        }
        this.writeListItem(parent, index + i, item, false);
      }
      this.applyItemErrors(parent, listPath, index, patch.items.length, patch.errors);
      for (let i = 0; i < patch.items.length; i++) {
        this.notifyListItem(parent, index + i, parent[index + i]);
        this.notify(pathKey(listPath, index + i), parent[index + i]);
      }
      return;
    }

    if (patch.data != null && typeof patch.data === 'object') {
      const data = mapPatchDataWithErrors(
        patch.data,
        patch.errors,
        relPath,
        this.fieldName,
        getDelegatedClientKeys(this.delegationContext.info),
      );
      this.mergeInto(this.rootObject, relPath, data);
      return;
    }

    // Error-only patch (no data): resolve waiters under this path with the
    // first error as a field value (GraphQL-tools Error-as-value pattern).
    if (patch.errors?.length) {
      const error = this.toClientError(patch.errors[0] as GraphQLError);
      const key = pathKey(relPath);
      if (key) {
        this.notify(key, error);
      }
      for (const [waiterKey, waiters] of this.waiters) {
        if (waiterKey.startsWith(key ? `${key}.` : '')) {
          for (const waiter of waiters) {
            waiter.resolve(error);
          }
          this.waiters.delete(waiterKey);
        }
      }
      // Also settle identity-based field waiters under this path / error paths.
      this.notifyFieldWaitersForErrorPatch(relPath, patch.errors);
    }
  }

  /**
   * Resolve identity-based field waiters affected by an error-only patch.
   */
  private notifyFieldWaitersForErrorPatch(
    relPath: ReadonlyArray<string | number>,
    errors: NonNullable<ExecutionResult['errors']>,
  ): void {
    const error = this.toClientError(errors[0] as GraphQLError);
    const parentsToNotify = new Set<Record<string, any>>();

    if (relPath.length === 0) {
      if (this.rootObject) {
        parentsToNotify.add(this.rootObject);
      }
    } else {
      const parentPath = relPath.slice(0, -1);
      const parent = getAtPath(this.rootObject, parentPath);
      if (parent != null && typeof parent === 'object' && !Array.isArray(parent)) {
        parentsToNotify.add(parent);
      }
      const atPath = getAtPath(this.rootObject, relPath);
      if (atPath != null && typeof atPath === 'object' && !Array.isArray(atPath)) {
        parentsToNotify.add(atPath);
      }
    }

    for (const err of errors) {
      if (!err.path?.length) {
        continue;
      }
      let errRel = err.path as ReadonlyArray<string | number>;
      if (errRel.length > 0 && errRel[0] === this.fieldName) {
        errRel = errRel.slice(1);
      }
      if (errRel.length === 0) {
        continue;
      }
      const parent = getAtPath(this.rootObject, errRel.slice(0, -1));
      if (parent != null && typeof parent === 'object' && !Array.isArray(parent)) {
        const key = String(errRel[errRel.length - 1]);
        this.notifyField(parent, key, this.toClientError(err as GraphQLError));
      }
    }

    // Fallback: any waiter whose parent sits under the patch path.
    for (let i = this.fieldWaiters.length - 1; i >= 0; i--) {
      const waiter = this.fieldWaiters[i]!;
      if (parentsToNotify.has(waiter.parent)) {
        waiter.deferred.resolve(error);
        this.fieldWaiters.splice(i, 1);
      }
    }
  }

  private toClientError(error: GraphQLError): GraphQLError {
    const converted = toClientError(error, getDelegatedClientKeys(this.delegationContext.info));
    const info = this.delegationContext.info;
    // A batched request clears the caller path. Each load relocates those errors later.
    if (info?.path == null || converted.path == null || converted.path.length === 0) {
      return converted;
    }
    if (converted.path[0] !== this.fieldName) {
      return converted;
    }
    const callerPath = responsePathAsArray(info.path);
    if (callerPath.length === 0) {
      return converted;
    }
    const nextPath = [...callerPath, ...converted.path.slice(1)];
    if (
      nextPath.length === converted.path.length &&
      nextPath.every((segment, index) => segment === converted.path![index])
    ) {
      return converted;
    }
    return relocatedError(converted, nextPath);
  }

  private mergeInto(
    root: Record<string, any>,
    relPath: ReadonlyArray<string | number>,
    data: Record<string, any>,
  ): void {
    let target = root;
    for (const segment of relPath) {
      if (typeof segment === 'string' && isDangerousObjectKey(segment)) {
        return;
      }
      if (target[segment] == null || typeof target[segment] !== 'object') {
        const created = typeof segment === 'number' ? [] : {};
        this.writeOwn(target, segment, created);
        attachReceiver(created, this, this.delegationContext);
      }
      target = target[segment];
    }

    for (const key of Object.keys(data)) {
      if (isDangerousObjectKey(key)) {
        continue;
      }
      const value = data[key];
      if (Object.prototype.hasOwnProperty.call(target, key)) {
        const existing = target[key];
        // Placeholder `undefined` from visitResult must be overwriteable once
        // the real deferred value arrives.
        if (existing === undefined) {
          if (value != null && typeof value === 'object') {
            attachReceiver(value, this, this.delegationContext);
          }
          this.writeOwn(target, key, value);
          this.notify(pathKey(relPath, key), value);
          this.notifyField(target, key, value);
          continue;
        }
        // Accumulated HTTP snapshots re-send fields we already have - only
        // descend into plain objects to pick up newly arrived nested keys.
        if (
          existing != null &&
          value != null &&
          typeof existing === 'object' &&
          typeof value === 'object' &&
          !Array.isArray(existing) &&
          !Array.isArray(value) &&
          !(value instanceof Error)
        ) {
          this.mergeInto(root, appendPath(relPath, key), value);
        } else if (
          Array.isArray(existing) &&
          value != null &&
          typeof value === 'object' &&
          !(value instanceof Error)
        ) {
          // Patches rebuilt from a list path (e.g. `items.1`) arrive as a
          // sparse array or an index-keyed object; descend into the items we
          // already hold so their deferred fields are filled. Nested lists
          // (existing item is itself an array) recurse the same way.
          const listPath = appendPath(relPath, key);
          for (const indexKey of Object.keys(value)) {
            const index = Number(indexKey);
            const item = value[indexKey];
            if (!Number.isInteger(index) || item === undefined) {
              continue;
            }
            const existingItem = existing[index];
            if (
              item != null &&
              typeof item === 'object' &&
              !(item instanceof Error) &&
              existingItem != null &&
              typeof existingItem === 'object' &&
              !(existingItem instanceof Error)
            ) {
              // Preserve identity of existing object items.
              this.mergeInto(root, appendPath(listPath, index), item);
            } else if (existingItem === undefined) {
              // Missing / undefined slots from accumulated snapshots: install,
              // attach receivers, and notify waiters so streamList can yield.
              if (item != null && typeof item === 'object' && !(item instanceof Error)) {
                attachReceiver(item, this, this.delegationContext);
              }
              this.writeListItem(existing, index, item);
              this.notify(pathKey(listPath, index), item);
            }
          }
        }
        continue;
      }

      if (value != null && typeof value === 'object' && !(value instanceof Error)) {
        attachReceiver(value, this, this.delegationContext);
      }
      this.writeOwn(target, key, value);
      this.notify(pathKey(relPath, key), value);
      this.notifyField(target, key, value);
    }
  }

  private notify(key: string, value: any): void {
    const waiters = this.waiters.get(key);
    if (!waiters) {
      return;
    }
    for (const waiter of waiters) {
      waiter.resolve(value);
    }
    this.waiters.delete(key);
  }

  private notifyField(parent: Record<string, any>, key: string, value: any): void {
    for (let i = this.fieldWaiters.length - 1; i >= 0; i--) {
      const waiter = this.fieldWaiters[i]!;
      if (waiter.parent === parent && waiter.key === key) {
        waiter.deferred.resolve(value);
        this.fieldWaiters.splice(i, 1);
      }
    }
    const copies = this.copies.get(parent);
    if (copies == null) {
      return;
    }
    for (const copy of copies) {
      this.notifyField(copy as Record<string, any>, key, value);
    }
  }
}

export function getReceiver(object: any): IncrementalReceiver | undefined {
  return object?.[RECEIVER_SYMBOL];
}

/**
 * A batched load can return while `@defer` or `@stream` patches are still
 * arriving. A plain resolver that reads the object then sees a partial value
 * and finishes. This view waits for those patches.
 */
export function followIncrementalValue(value: any): any {
  if (value == null || typeof value !== 'object' || value instanceof Error) {
    return value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map(item => {
      const followed = followIncrementalValue(item);
      if (followed !== item) {
        changed = true;
      }
      return followed;
    });
    return changed ? next : value;
  }
  const receiver = getReceiver(value);
  if (receiver == null || !receiver.isOpen()) {
    return value;
  }
  return new Proxy(value, {
    get(target, key, proxy) {
      if (key === PROXY_TARGET) {
        return target;
      }
      const current = Reflect.get(target, key, proxy);
      if (typeof key !== 'string' || !receiver.isOpen()) {
        return current;
      }
      if (current === undefined) {
        return receiver
          .requestField(target, key)
          .then(resolved => followIncrementalValue(resolved));
      }
      // Only a field selected with `@stream` is still receiving items. An
      // ordinary list or an array-valued scalar stays an array.
      if (Array.isArray(current) && receiver.isStreamedField(key)) {
        return receiver.streamList(current);
      }
      return followIncrementalValue(current);
    },
  });
}

function collectStreamedFields(
  fieldNodes: ReadonlyArray<FieldNode> | undefined,
  fragments: GraphQLResolveInfo['fragments'] | undefined,
  streamed: Set<string>,
  visited: Set<string>,
): void {
  if (fieldNodes == null) {
    return;
  }
  for (const fieldNode of fieldNodes) {
    collectStreamedSelections(fieldNode.selectionSet?.selections, fragments, streamed, visited);
  }
}

function collectStreamedSelections(
  selections: ReadonlyArray<SelectionNode> | undefined,
  fragments: GraphQLResolveInfo['fragments'] | undefined,
  streamed: Set<string>,
  visited: Set<string>,
): void {
  if (selections == null) {
    return;
  }
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      if (selection.directives?.some(directive => directive.name.value === 'stream')) {
        streamed.add(selection.alias?.value ?? selection.name.value);
        streamed.add(selection.name.value);
      }
      collectStreamedSelections(selection.selectionSet?.selections, fragments, streamed, visited);
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      collectStreamedSelections(selection.selectionSet.selections, fragments, streamed, visited);
      continue;
    }
    const fragmentName = selection.name.value;
    if (visited.has(fragmentName)) {
      continue;
    }
    visited.add(fragmentName);
    const fragment = fragments?.[fragmentName];
    collectStreamedSelections(fragment?.selectionSet.selections, fragments, streamed, visited);
  }
}

const PROXY_TARGET = Symbol('graphql-tools.incrementalProxyTarget');

function incrementalTarget(parent: Record<string, any>): Record<string, any> {
  const target = (parent as Record<PropertyKey, any> | undefined)?.[PROXY_TARGET];
  return target != null && typeof target === 'object' ? target : parent;
}

function attachReceiver(
  object: any,
  receiver: IncrementalReceiver,
  delegationContext: DelegationContext<any>,
): void {
  if (object == null || typeof object !== 'object') {
    return;
  }
  if (Array.isArray(object)) {
    if (object[RECEIVER_SYMBOL] !== receiver) {
      Object.defineProperty(object, RECEIVER_SYMBOL, {
        value: receiver,
        writable: true,
        configurable: true,
      });
    }
    for (let i = 0; i < object.length; i++) {
      attachReceiver(object[i], receiver, delegationContext);
    }
    return;
  }
  // Already wired for this stream - skip defineProperty + child walk.
  if (object[RECEIVER_SYMBOL] === receiver) {
    return;
  }
  if (!isExternalObject(object)) {
    annotateExternalObject(object, [], delegationContext.subschema, Object.create(null));
  }
  Object.defineProperty(object, RECEIVER_SYMBOL, {
    value: receiver,
    writable: true,
    configurable: true,
  });
  const keys = Object.keys(object);
  for (let i = 0; i < keys.length; i++) {
    const value = object[keys[i]!];
    if (value != null && typeof value === 'object') {
      attachReceiver(value, receiver, delegationContext);
    }
  }
}

function pathKey(path: ReadonlyArray<string | number>, extra?: string | number): string {
  if (extra === undefined) {
    return path.length === 0 ? '' : path.join('.');
  }
  if (path.length === 0) {
    return String(extra);
  }
  return `${path.join('.')}.${extra}`;
}

function appendPath(
  path: ReadonlyArray<string | number>,
  segment: string | number,
): ReadonlyArray<string | number> {
  if (path.length === 0) {
    return [segment];
  }
  const next = path.slice() as Array<string | number>;
  next.push(segment);
  return next;
}

function getAtPath(root: Record<string, any> | null, path: ReadonlyArray<string | number>): any {
  if (root == null) {
    return undefined;
  }
  let current: any = root;
  for (let i = 0; i < path.length; i++) {
    if (current == null || typeof current !== 'object') {
      return undefined;
    }
    const segment = path[i]!;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

/** True when every path segment exists and the final value is not `undefined`. */
function hasDefinedValue(
  root: Record<string, any> | null,
  path: ReadonlyArray<string | number>,
): boolean {
  if (root == null) {
    return false;
  }
  if (path.length === 0) {
    return true;
  }
  let current: any = root;
  for (let i = 0; i < path.length; i++) {
    if (current == null || typeof current !== 'object') {
      return false;
    }
    const segment = path[i]!;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return false;
    }
    current = current[segment];
  }
  return current !== undefined;
}

/**
 * When a deferred patch carries both `data: { field: null }` and field errors,
 * surface the GraphQLError as the field value so `resolveExternalValue` can
 * report it on the gateway incremental stream.
 */
function mapPatchDataWithErrors(
  data: Record<string, any>,
  errors: ExecutionResult['errors'] | undefined,
  relPath: ReadonlyArray<string | number>,
  fieldName: string | undefined,
  clientKeys: ClientKeyClashes | null,
): Record<string, any> {
  if (!errors?.length) {
    return data;
  }
  const mapped: Record<string, any> = { ...data };
  for (const error of errors) {
    if (!error.path?.length) {
      continue;
    }
    // Resolve the error path relative to the patch path so nested nulls
    // (e.g. profile.name under a patch at …profile) keep their errors.
    const relative = errorPathRelativeToPatch(
      error.path as ReadonlyArray<string | number>,
      relPath,
      fieldName,
    );
    if (relative.length === 0) {
      continue;
    }
    let cursor: any = mapped;
    for (let i = 0; i < relative.length - 1; i++) {
      if (cursor == null || typeof cursor !== 'object') {
        cursor = null;
        break;
      }
      cursor = cursor[relative[i] as string];
    }
    if (cursor != null && typeof cursor === 'object') {
      const leafKey = relative[relative.length - 1]!;
      if (
        Object.prototype.hasOwnProperty.call(cursor, leafKey) &&
        cursor[leafKey as string] == null
      ) {
        setOwnProp(cursor, leafKey, toClientError(error as GraphQLError, clientKeys));
      }
    }
  }
  return mapped;
}

function errorPathRelativeToPatch(
  errorPath: ReadonlyArray<string | number>,
  relPath: ReadonlyArray<string | number>,
  fieldName?: string,
): ReadonlyArray<string | number> {
  let path = errorPath;
  // Absolute subgraph paths often start with the delegated field name.
  if (fieldName != null && path[0] === fieldName) {
    path = path.slice(1);
  }
  if (relPath.length === 0) {
    return path;
  }
  // Find relPath as a contiguous sequence in path; remainder is nested.
  for (let start = 0; start <= path.length - relPath.length; start++) {
    let ok = true;
    for (let i = 0; i < relPath.length; i++) {
      if (path[start + i] !== relPath[i]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      return path.slice(start + relPath.length);
    }
  }
  // Direct-child fallback: last segment only (previous behaviour).
  return path.slice(-1);
}
