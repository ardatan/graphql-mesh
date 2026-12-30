import type { GraphQLError } from 'graphql';
import { relocatedError } from '@graphql-tools/utils';
import { restoreMergeFieldErrorPath } from '../mergeEntry.js';
import type { BackboneExecutionContext, StitchBatchAlias } from '../types.js';
import { collectEntitiesAtPathWithPaths } from './entitiesAtPath.js';
import type { BatchErrorGroup } from './entityLists.js';
import { pushMergeFailureErrors } from './errors.js';
import { restoreUnownedErrorSuffix } from './valuesFromResults.js';

type GatewayPath = Array<string | number>;

const NO_PARENTS: ReadonlyArray<Record<string, any>> = [];

type BatchAliasParents = {
  aliasIndex: number;
  parents: ReadonlyArray<Record<string, any>>;
  parentKeyIndex: readonly number[];
  keyOffset: number;
  keyCount: number;
};

/** Maps the errors of one batch request to the gateway paths of the parents they affect. */
export class BatchErrors {
  /** Keys whose whole entity failed and whose errors are already on the selected fields. */
  readonly failedKeys = new Set<number>();
  private readonly parentsByKey = new Map<BatchAliasParents, Array<Array<Record<string, any>>>>();
  private readonly paths = new Map<BatchAliasParents, Map<Record<string, any>, GatewayPath[]>>();

  constructor(
    private readonly ctx: BackboneExecutionContext,
    private readonly aliases: readonly StitchBatchAlias[],
    private readonly prepared: readonly BatchAliasParents[],
  ) {}

  add({ errors, fieldName, aliasIndices, rawToKeyIndices }: BatchErrorGroup): void {
    const members = aliasIndices?.map(i => this.prepared[i]!) ?? this.prepared;
    for (const error of errors) {
      const path = error.path;
      if (path?.[0] === fieldName && path.length === 1 && members.some(m => m.keyCount > 0)) {
        for (const member of members) {
          this.failMember(member, error);
        }
        continue;
      }
      if (path?.[0] !== fieldName || typeof path[1] !== 'number') {
        this.ctx.errors.push(error);
        continue;
      }
      const rawIndex = path[1];
      const keyIndices =
        rawToKeyIndices == null ? [rawIndex] : (rawToKeyIndices.get(rawIndex) ?? []);
      let located = false;
      for (const keyIndex of keyIndices) {
        const member = members.find(
          m => keyIndex >= m.keyOffset && keyIndex < m.keyOffset + m.keyCount,
        );
        if (member == null) {
          continue;
        }
        const alias = this.aliases[member.aliasIndex]!;
        const suffix = restoreMergeFieldErrorPath(path.slice(2), alias.fieldAliasRestore);
        for (const parent of this.parentsOf(member, keyIndex - member.keyOffset)) {
          located = true;
          if (path.length === 2) {
            this.failedKeys.add(keyIndex);
            this.failParent(member, parent, error);
            continue;
          }
          for (const prefix of this.pathsOf(member, parent)) {
            this.ctx.errors.push(relocatedError(error, [...prefix, ...suffix]));
          }
        }
      }
      if (!located) {
        this.addUnowned(error, fieldName, rawIndex, members);
      }
    }
  }

  /** Report a failed request on every parent of the batch. */
  failAll(err: unknown): void {
    for (const member of this.prepared) {
      this.failMember(member, err);
    }
  }

  failParent(member: BatchAliasParents, parent: Record<string, any>, err: unknown): void {
    const alias = this.aliases[member.aliasIndex]!;
    const typeName = typeof parent.__typename === 'string' ? parent.__typename : undefined;
    for (const prefix of this.pathsOf(member, parent)) {
      pushMergeFailureErrors(
        this.ctx,
        err,
        prefix,
        alias.selectionSet,
        typeName,
        alias.leafKeySelection,
      );
    }
  }

  private failMember(member: BatchAliasParents, err: unknown): void {
    for (let i = 0; i < member.parents.length; i++) {
      if (member.parentKeyIndex[i]! >= 0) {
        this.failParent(member, member.parents[i]!, err);
      }
    }
  }

  /** Keep the subgraph path with the client field names when no parent is known. */
  private addUnowned(
    error: GraphQLError,
    fieldName: string,
    rawIndex: number,
    members: readonly BatchAliasParents[],
  ): void {
    const suffix = restoreUnownedErrorSuffix(
      error.path!.slice(2),
      members.map(member => this.aliases[member.aliasIndex]?.fieldAliasRestore),
    );
    this.ctx.errors.push(
      suffix == null ? error : relocatedError(error, [fieldName, rawIndex, ...suffix]),
    );
  }

  private parentsOf(
    member: BatchAliasParents,
    keyIndex: number,
  ): ReadonlyArray<Record<string, any>> {
    let byKey = this.parentsByKey.get(member);
    if (byKey == null) {
      byKey = [];
      for (let i = 0; i < member.parents.length; i++) {
        const index = member.parentKeyIndex[i]!;
        if (index >= 0) {
          (byKey[index] ??= []).push(member.parents[i]!);
        }
      }
      this.parentsByKey.set(member, byKey);
    }
    return byKey[keyIndex] ?? NO_PARENTS;
  }

  private pathsOf(member: BatchAliasParents, parent: Record<string, any>): GatewayPath[] {
    let paths = this.paths.get(member);
    if (paths == null) {
      paths = new Map();
      for (const path of this.aliases[member.aliasIndex]!.flattenPaths) {
        for (const { entity, gatewayPath } of collectEntitiesAtPathWithPaths(
          this.ctx.data,
          path,
          [],
          false,
        )) {
          const list = paths.get(entity);
          if (list == null) {
            paths.set(entity, [gatewayPath]);
          } else {
            list.push(gatewayPath);
          }
        }
      }
      this.paths.set(member, paths);
    }
    return paths.get(parent) ?? [[]];
  }
}
