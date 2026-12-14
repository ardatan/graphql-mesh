import { batchFieldPathsFromJsonSelection } from '@graphql-mesh/json-selection';
import type { PathSegment, QueryPlanBuildNode } from '../../../types.js';
import {
  rootInputSuffixesFromResolveToTemplates,
  SIMPLE_RESOLVE_TO_PARENT_PATH,
} from '../config.js';
import { parentPathsFromJsonSelection } from '../jsonSelection/index.js';

export { wireResolveToBatchArgDeps } from './wire.js';

type ResolveToBatch = NonNullable<
  Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>['resolveToBatch']
>;

/**
 * Parent path suffixes a resolveTo BatchFetch reads: classic keyField, every
 * `$batch.path` / `$this.path` from JSON sourceArgs, `$this` from JSON
 * additionalArgs, and `{root.*}` additionalArg templates.
 */
export function resolveToBatchInputPathSuffixes(batch: ResolveToBatch): PathSegment[][] {
  const inputSuffixes: PathSegment[][] = [];
  const seen = new Set<string>();
  const push = (parts: string[]) => {
    if (!parts.length) {
      return;
    }
    const key = parts.join('\0');
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    inputSuffixes.push(parts);
  };
  if (batch.keyField && SIMPLE_RESOLVE_TO_PARENT_PATH.test(batch.keyField)) {
    push(batch.keyField.split('.'));
  }
  for (const path of batchFieldPathsFromJsonSelection(batch.sourceArgsJsonSelection)) {
    if (SIMPLE_RESOLVE_TO_PARENT_PATH.test(path)) {
      push(path.split('.'));
    }
  }
  // Classic keysArg batches can still take string sourceArgs with `$this` (e.g.
  // `locale: $this.preferences.locale`); wait on those producers too.
  for (const parts of parentPathsFromJsonSelection(batch.sourceArgsJsonSelection)) {
    push(parts.map(String));
  }
  for (const parts of parentPathsFromJsonSelection(batch.additionalArgsJsonSelection)) {
    push(parts.map(String));
  }
  for (const suffix of rootInputSuffixesFromResolveToTemplates(batch.additionalArgTemplates)) {
    push(suffix.map(String));
  }
  return inputSuffixes;
}
