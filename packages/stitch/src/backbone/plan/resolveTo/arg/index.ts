export type { ResolveToArgPrimitive, ResolveToArgValue, ResolveToArgMap } from './path.js';
export {
  RESOLVE_TO_INTERPOLATION_ROOTS,
  normalizeInterpolationAliasKey,
  parseResolveToArgPath,
  normalizePrefixedBrackets,
} from './path.js';
export {
  flattenSourceArgTemplates,
  mergeFlattenedResolveToArgTemplates,
  collectResolveToArgStrings,
  templatesNeedFieldArgs,
  evaluateResolveToArgValue,
} from './flatten.js';
export { validateResolveToConfig, sourceArgsSupportedByResolveToWrite } from './validate.js';
export { tryObjectArgsToJsonSelection } from './compile.js';
