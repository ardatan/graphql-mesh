/** Shared scanner primitives for Mesh protocol binder syntax validators. */

/**
 * Drop `#` comments to end of line, keeping `#` inside quoted strings.
 * Mongo binders keep quote state across lines (`carryQuoteAcrossLines`), SQL binders reset it per line.
 */
export function stripInlineHashComments(source: string, carryQuoteAcrossLines = false): string {
  let carriedQuote: '"' | "'" | null = null;
  return source
    .split('\n')
    .map(line => {
      let inQuote: '"' | "'" | null = carryQuoteAcrossLines ? carriedQuote : null;
      let cutAt = line.length;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inQuote) {
          if (c === '\\') {
            i++;
            continue;
          }
          if (c === inQuote) inQuote = null;
          continue;
        }
        if (c === '"' || c === "'") {
          inQuote = c;
          continue;
        }
        if (c === '#') {
          cutAt = i;
          break;
        }
      }
      if (carryQuoteAcrossLines) carriedQuote = inQuote;
      return line.slice(0, cutAt);
    })
    .join('\n');
}

export function skipWs(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  return i;
}

export function isIdentStart(c: string): boolean {
  return /[A-Za-z_]/.test(c);
}

export function isIdentCont(c: string): boolean {
  return /[A-Za-z0-9_]/.test(c);
}

/** Read an identifier starting exactly at `start` (no leading whitespace skip). */
export function readIdentStrict(text: string, start: number): { value: string; next: number } {
  if (start >= text.length || !isIdentStart(text[start]!)) {
    throw new Error(
      `expected identifier at index ${start} near "${text.slice(start, start + 20)}"`,
    );
  }
  let i = start + 1;
  while (i < text.length && isIdentCont(text[i]!)) i++;
  return { value: text.slice(start, i), next: i };
}

export function readIdent(text: string, start: number): { value: string; next: number } {
  return readIdentStrict(text, skipWs(text, start));
}

/** Dotted identifier path where every segment must start right after its dot (`address.street`). */
export function readDottedIdent(text: string, start: number): { value: string; next: number } {
  const first = readIdentStrict(text, start);
  let value = first.value;
  let i = first.next;
  while (i < text.length && text[i] === '.') {
    i++;
    const next = readIdentStrict(text, i);
    value += `.${next.value}`;
    i = next.next;
  }
  return { value, next: i };
}

export function readQuoted(text: string, start: number): number {
  const q = text[start];
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (c === q) {
      return i + 1;
    }
    i++;
  }
  throw new Error('unclosed string literal');
}

/** Scan a JSON-like number; returns the end index, or `null` when the token is not a finite number. */
export function readNumberLiteral(text: string, start: number): number | null {
  let i = start;
  if (text[i] === '-') i++;
  if (i >= text.length || text[i]! < '0' || text[i]! > '9') return null;
  while (i < text.length && text[i]! >= '0' && text[i]! <= '9') i++;
  if (i < text.length && text[i] === '.') {
    i++;
    if (i >= text.length || text[i]! < '0' || text[i]! > '9') return null;
    while (i < text.length && text[i]! >= '0' && text[i]! <= '9') i++;
  }
  if (i < text.length && (text[i] === 'e' || text[i] === 'E')) {
    i++;
    if (i < text.length && (text[i] === '+' || text[i] === '-')) i++;
    if (i >= text.length || text[i]! < '0' || text[i]! > '9') return null;
    while (i < text.length && text[i]! >= '0' && text[i]! <= '9') i++;
  }
  if (i < text.length && isIdentCont(text[i]!)) return null;
  if (!Number.isFinite(Number(text.slice(start, i)))) return null;
  return i;
}

/** Index of the first `,` at angle-bracket depth 0, or -1. */
export function findDepth0Comma(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '<') depth++;
    else if (c === '>') depth--;
    else if (c === ',' && depth === 0) return i;
  }
  return -1;
}
