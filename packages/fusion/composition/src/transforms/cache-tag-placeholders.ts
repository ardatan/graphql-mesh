/**
 * Remap `{$args.*}` / `{$key.*}` placeholders inside Federation `@cacheTag(format:)`
 * strings when Mesh rename/prefix transforms change argument or field names.
 */

const CACHE_TAG_PLACEHOLDER_RE = /\{\$(args|key)\.([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function rewriteCacheTagFormatPlaceholders(
  format: string,
  argRenameMap?: Map<string, string>,
  keyFieldRenameMap?: Map<string, string>,
): string {
  if (!format.includes('{$')) {
    return format;
  }
  return format.replace(CACHE_TAG_PLACEHOLDER_RE, (match, kind: string, name: string) => {
    if (kind === 'args' && argRenameMap?.has(name)) {
      return `{$args.${argRenameMap.get(name)}}`;
    }
    if (kind === 'key' && keyFieldRenameMap?.has(name)) {
      return `{$key.${keyFieldRenameMap.get(name)}}`;
    }
    return match;
  });
}

/**
 * Rewrite `cacheTag` directive `format` arguments in a directive-extensions bag.
 * Returns the same object when nothing changes.
 */
export function rewriteCacheTagDirectiveFormats<T extends Record<string, any[] | undefined>>(
  directives: T,
  argRenameMap?: Map<string, string>,
  keyFieldRenameMap?: Map<string, string>,
): T {
  const annotations = directives.cacheTag;
  if (!annotations?.length) {
    return directives;
  }
  let changed = false;
  const next = annotations.map(annotation => {
    if (typeof annotation?.format !== 'string') {
      return annotation;
    }
    const rewritten = rewriteCacheTagFormatPlaceholders(
      annotation.format,
      argRenameMap,
      keyFieldRenameMap,
    );
    if (rewritten === annotation.format) {
      return annotation;
    }
    changed = true;
    return { ...annotation, format: rewritten };
  });
  if (!changed) {
    return directives;
  }
  return { ...directives, cacheTag: next };
}
