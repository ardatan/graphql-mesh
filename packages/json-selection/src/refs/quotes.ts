/** Whether `needle` appears outside JSONSelection string literals. */
export function jsonSelectionReferencesOutsideQuotes(
  selection: string,
  needle: '$batch' | '$this' | '$args',
): boolean {
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  for (let i = 0; i <= selection.length - needle.length; i++) {
    const c = selection[i]!;
    if (escape) {
      escape = false;
      continue;
    }
    if ((inSingle || inDouble) && c === '\\') {
      escape = true;
      continue;
    }
    if (!inDouble && c === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && c === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) {
      continue;
    }
    if (!selection.startsWith(needle, i)) {
      continue;
    }
    const before = i > 0 ? selection[i - 1]! : '';
    const after = selection[i + needle.length];
    if (/[A-Za-z0-9_$]/.test(before)) {
      continue;
    }
    if (after != null && /[A-Za-z0-9_$]/.test(after)) {
      continue;
    }
    return true;
  }
  return false;
}

export function stripQuotedRegions(selection: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  for (let i = 0; i < selection.length; i++) {
    const c = selection[i]!;
    if (escape) {
      out += inSingle || inDouble ? ' ' : c;
      escape = false;
      continue;
    }
    if ((inSingle || inDouble) && c === '\\') {
      escape = true;
      out += ' ';
      continue;
    }
    if (!inDouble && c === "'") {
      inSingle = !inSingle;
      out += ' ';
      continue;
    }
    if (!inSingle && c === '"') {
      inDouble = !inDouble;
      out += ' ';
      continue;
    }
    if (inSingle || inDouble) {
      out += ' ';
      continue;
    }
    out += c;
  }
  return out;
}

export function skipQuotedStringEnd(body: string, i: number): number {
  const quote = body[i]!;
  let j = i + 1;
  let escape = false;
  while (j < body.length) {
    const ch = body[j]!;
    if (escape) {
      escape = false;
      j++;
      continue;
    }
    if (ch === '\\') {
      escape = true;
      j++;
      continue;
    }
    if (ch === quote) {
      return j + 1;
    }
    j++;
  }
  return body.length;
}
