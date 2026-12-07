/** Blank quoted regions with a linear scan (avoids CodeQL js/polynomial-redos). */
export function blankQuotedRegions(selection: string): string {
  let out = '';
  let i = 0;
  while (i < selection.length) {
    const c = selection[i]!;
    if (c === '"' || c === "'") {
      const end = skipJsonQuotedString(selection, i);
      out += ' '.repeat(end - i);
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

export function skipJsonQuotedString(selection: string, start: number): number {
  const quote = selection[start]!;
  let i = start + 1;
  let escape = false;
  while (i < selection.length) {
    const c = selection[i]!;
    if (escape) {
      escape = false;
      i++;
      continue;
    }
    if (c === '\\') {
      escape = true;
      i++;
      continue;
    }
    if (c === quote) {
      return i + 1;
    }
    i++;
  }
  return selection.length;
}
