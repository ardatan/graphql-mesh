import {
  isKeyValueCacheSets,
  type KeyValueCache,
  type KeyValueCacheSetOptions,
} from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  buildForwardSetMember,
  getResponseForwardSetKey,
  parseForwardSetMember,
} from './index-keys.js';
import { observePromise } from './storage.js';

export type PendingSetMember = { setKey: string; member: string };

export function cacheSupportsSets(cache: KeyValueCache): boolean {
  return isKeyValueCacheSets(cache);
}

export function queueForwardSetWrite(params: {
  meshCache: KeyValueCache;
  entryId: string;
  responseId: string;
  owner: string;
  ttlConfig: KeyValueCacheSetOptions | undefined;
  pendingSetMembers: PendingSetMember[];
  indexJobs: PromiseLike<unknown>[];
  onSyncError: (err: unknown) => void;
}): void {
  const { meshCache, entryId, responseId, owner, ttlConfig, pendingSetMembers, indexJobs } = params;
  if (!isKeyValueCacheSets(meshCache)) {
    return;
  }
  const setKey = getResponseForwardSetKey(entryId);
  const member = buildForwardSetMember(responseId, owner);
  pendingSetMembers.push({ setKey, member });
  try {
    const job = meshCache.addSetMembers(setKey, [member], ttlConfig);
    if (isPromise(job)) {
      indexJobs.push(observePromise(job));
    }
  } catch (err) {
    params.onSyncError(err);
    throw err;
  }
}

export function rollbackSetMembers(
  meshCache: KeyValueCache,
  pendingSetMembers: PendingSetMember[],
): MaybePromise<void> {
  if (!isKeyValueCacheSets(meshCache) || pendingSetMembers.length === 0) {
    return undefined;
  }
  const byKey = new Map<string, string[]>();
  for (const { setKey, member } of pendingSetMembers) {
    let list = byKey.get(setKey);
    if (!list) {
      list = [];
      byKey.set(setKey, list);
    }
    list.push(member);
  }
  const jobs: PromiseLike<unknown>[] = [];
  for (const [setKey, members] of byKey) {
    try {
      const job = meshCache.removeSetMembers(setKey, members);
      if (isPromise(job)) {
        jobs.push(observePromise(job));
      }
    } catch {
      // Best-effort rollback; surface the original write error to the caller.
    }
  }
  if (jobs.length === 0) {
    return undefined;
  }
  if (jobs.length === 1) {
    return Promise.resolve(jobs[0]).then(() => undefined);
  }
  return Promise.all(jobs).then(() => undefined);
}

export function collectSetForwardMembers(
  meshCache: KeyValueCache,
  entryIds: Iterable<string>,
  record: (
    responseId: string,
    owner: string,
    setKey: string,
    member: string,
    entryId: string,
  ) => void,
): MaybePromise<void> {
  if (!isKeyValueCacheSets(meshCache)) {
    return undefined;
  }
  const jobs: PromiseLike<unknown>[] = [];
  for (const entryId of entryIds) {
    const setKey = getResponseForwardSetKey(entryId);
    let job: MaybePromise<unknown>;
    try {
      job = handleMaybePromise(
        () => meshCache.getSetMembers(setKey),
        members => {
          for (const member of members) {
            const parsed = parseForwardSetMember(member);
            if (!parsed) {
              continue;
            }
            record(parsed.responseId, parsed.owner, setKey, member, entryId);
          }
        },
      );
    } catch (err) {
      job = Promise.reject(err);
    }
    if (isPromise(job)) {
      jobs.push(observePromise(job));
    }
  }
  if (jobs.length === 0) {
    return undefined;
  }
  if (jobs.length === 1) {
    return Promise.resolve(jobs[0]).then(() => undefined);
  }
  return Promise.all(jobs).then(() => undefined);
}

export function removeCollectedSetMembers(
  meshCache: KeyValueCache,
  pendingSetMembers: Iterable<PendingSetMember>,
): MaybePromise<void> {
  return rollbackSetMembers(meshCache, [...pendingSetMembers]);
}
