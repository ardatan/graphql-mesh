import {
  mergeFlattenedResolveToArgTemplates,
  tryObjectArgsToJsonSelection,
  type ResolveToArgMap,
} from './arg/index.js';
import type { ResolveToPlanConfig } from './config.js';
import {
  isResolveToJsonSourceArgs,
  resolveToJsonSourceArgsUsesBatch,
} from './jsonSelection/index.js';

export type CompiledResolveToJsonArgs = {
  sourceArgsObject: ResolveToArgMap | undefined;
  additionalArgsObject: ResolveToArgMap | undefined;
  sourceArgsJsonSelection: string | undefined;
  additionalArgsJsonSelection: string | undefined;
  sourceArgsTranslatedFromObject: boolean;
  additionalArgsTranslatedFromObject: boolean;
  sourceArgsJsonBatch: boolean;
  isResolveToBatch: boolean;
};

/**
 * Compile `@resolveTo` sourceArgs / additionalArgs into JSONSelection strings
 * when object maps translate safely, and detect `$batch` / classic batch nodes.
 */
export function compileResolveToJsonArgs(
  resolveTo: ResolveToPlanConfig,
): CompiledResolveToJsonArgs {
  const sourceArgsWasJsonString = isResolveToJsonSourceArgs(resolveTo.sourceArgs);
  const additionalArgsWasJsonString = isResolveToJsonSourceArgs(resolveTo.additionalArgs);
  const sourceArgsObject =
    !sourceArgsWasJsonString && typeof resolveTo.sourceArgs === 'object' && resolveTo.sourceArgs
      ? (resolveTo.sourceArgs as ResolveToArgMap)
      : undefined;
  const additionalArgsObject =
    !additionalArgsWasJsonString &&
    typeof resolveTo.additionalArgs === 'object' &&
    resolveTo.additionalArgs
      ? (resolveTo.additionalArgs as ResolveToArgMap)
      : undefined;
  let sourceArgsJsonSelection = sourceArgsWasJsonString
    ? String(resolveTo.sourceArgs).trim()
    : undefined;
  let additionalArgsJsonSelection = additionalArgsWasJsonString
    ? String(resolveTo.additionalArgs).trim()
    : undefined;
  let sourceArgsTranslatedFromObject = false;
  let additionalArgsTranslatedFromObject = false;
  // Object maps: compile to JSONSelection when safe. When both sourceArgs and
  // additionalArgs are objects, flatten-merge first so nested leaves under a
  // shared top-level key compose, then compile once (Object.assign of two
  // JSONSelection results would overwrite nested objects).
  if (sourceArgsObject && additionalArgsObject) {
    const merged = mergeFlattenedResolveToArgTemplates(sourceArgsObject, additionalArgsObject);
    const translated = tryObjectArgsToJsonSelection(merged);
    if (translated) {
      additionalArgsJsonSelection = translated;
      additionalArgsTranslatedFromObject = true;
      sourceArgsTranslatedFromObject = true;
    }
  } else if (sourceArgsObject) {
    sourceArgsJsonSelection = tryObjectArgsToJsonSelection(sourceArgsObject);
    sourceArgsTranslatedFromObject = Boolean(sourceArgsJsonSelection);
  } else if (additionalArgsObject) {
    additionalArgsJsonSelection = tryObjectArgsToJsonSelection(additionalArgsObject);
    additionalArgsTranslatedFromObject = Boolean(additionalArgsJsonSelection);
  }
  const sourceArgsJsonBatch = Boolean(
    sourceArgsWasJsonString &&
    sourceArgsJsonSelection &&
    resolveToJsonSourceArgsUsesBatch(sourceArgsJsonSelection),
  );
  const isResolveToBatch = Boolean(
    sourceArgsJsonBatch || (resolveTo.keysArg && resolveTo.keyField),
  );
  return {
    sourceArgsObject,
    additionalArgsObject,
    sourceArgsJsonSelection,
    additionalArgsJsonSelection,
    sourceArgsTranslatedFromObject,
    additionalArgsTranslatedFromObject,
    sourceArgsJsonBatch,
    isResolveToBatch,
  };
}
