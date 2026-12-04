/** Shared scanner primitives for Mesh protocol binder syntax validators. */

export function stripInlineHashComments(source: string): string {
  return source
    .split('\n')
    .map(line => {
      const idx = line.indexOf('#');
      if (idx === -1) return line;
      let inQuote: '"' | "'" | null = null;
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
          return line.slice(0, i);
        }
      }
      return line;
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

export function readIdent(text: string, start: number): { value: string; next: number } {
  const i0 = skipWs(text, start);
  if (i0 >= text.length || !isIdentStart(text[i0]!)) {
    throw new Error(`expected identifier at index ${i0} near "${text.slice(i0, i0 + 20)}"`);
  }
  let i = i0 + 1;
  while (i < text.length && isIdentCont(text[i]!)) i++;
  return { value: text.slice(i0, i), next: i };
}

export function readDottedIdent(text: string, start: number): { value: string; next: number } {
  const first = readIdent(text, start);
  let value = first.value;
  let i = first.next;
  while (i < text.length && text[i] === '.') {
    i++;
    const next = readIdent(text, i);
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
  return i;
}
