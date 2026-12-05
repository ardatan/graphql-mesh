/**
 * Skip whitespace and `#` line comments in protobuf `args` / `selection` mapping
 * strings (documentation-only; loader emit / hand SDL). Comments run to the next
 * newline or to end of string.
 *
 * Keep {@link PROTOBUF_MAPPING_SKIP_WS} identical to this function: composition
 * bind-rewrite regexes use that source string for the same gaps the parser skips.
 */
export function skipProtobufMappingWs(source: string, i: number): number {
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      i++;
      continue;
    }
    if (source[i] === '#') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    break;
  }
  return i;
}

/**
 * Regex source matching one {@link skipProtobufMappingWs} span: whitespace or a
 * `#` comment to EOL/EOS.
 */
export const PROTOBUF_MAPPING_SKIP_WS = '(?:\\s|#[^\\n]*)*';
