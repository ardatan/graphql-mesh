const GRAPHQL_NAME_RE = /^[_A-Za-z][_0-9A-Za-z]*$/;

export function parseResolveToArgPath(path: string): string[] | null {
  if (!path) {
    return null;
  }
  const parts: string[] = [];
  let i = 0;
  while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
    i++;
  }
  const head = path.slice(0, i);
  if (!GRAPHQL_NAME_RE.test(head)) {
    return null;
  }
  parts.push(head);
  while (i < path.length) {
    const ch = path[i]!;
    if (ch === '.') {
      i++;
      const start = i;
      while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
        i++;
      }
      if (i === start) {
        return null;
      }
      parts.push(path.slice(start, i));
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= path.length) {
        return null;
      }
      const quote = path[i]!;
      if (quote === "'" || quote === '"') {
        let key = '';
        let j = i + 1;
        let closed = false;
        for (; j < path.length; j++) {
          const c = path[j]!;
          if (c === '\\' && j + 1 < path.length) {
            key += path[++j]!;
          } else if (c === quote && path[j + 1] === ']') {
            closed = true;
            break;
          } else {
            key += c;
          }
        }
        if (!closed || !key.length) {
          return null;
        }
        parts.push(key);
        i = j + 2;
        continue;
      }
      if (quote === '`') {
        return null;
      }
      const end = path.indexOf(']', i);
      if (end < 0) {
        return null;
      }
      const seg = path.slice(i, end);
      if (!seg.length || /[[\]'"`.]/.test(seg)) {
        return null;
      }
      parts.push(seg);
      i = end + 1;
      continue;
    }
    return null;
  }
  return parts.length > 0 ? parts : null;
}

export function isValidPrefixedBracketKey(key: string, prefix: 'root' | 'args'): boolean {
  if (key === prefix || !key.startsWith(prefix)) {
    return true;
  }
  const rest = key.slice(prefix.length);
  if (rest.startsWith('#') || rest.startsWith('|')) {
    return true;
  }
  if (!rest.startsWith('[') && !rest.startsWith('.')) {
    return false;
  }
  let i = 0;
  while (i < rest.length) {
    const ch = rest[i]!;
    if (ch === '#' || ch === '|') {
      break;
    }
    if (ch === '.') {
      i++;
      const start = i;
      while (
        i < rest.length &&
        rest[i] !== '.' &&
        rest[i] !== '[' &&
        rest[i] !== ']' &&
        rest[i] !== '#' &&
        rest[i] !== '|'
      ) {
        i++;
      }
      if (i === start) {
        return false;
      }
      if (/['"`]/.test(rest.slice(start, i))) {
        return false;
      }
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= rest.length) {
        return false;
      }
      const quote = rest[i]!;
      if (quote === '`') {
        return false;
      }
      if (quote === "'" || quote === '"') {
        let len = 0;
        let j = i + 1;
        let closed = false;
        for (; j < rest.length; j++) {
          const c = rest[j]!;
          if (c === '\\' && j + 1 < rest.length) {
            j++;
            len++;
          } else if (c === quote && rest[j + 1] === ']') {
            closed = true;
            break;
          } else {
            len++;
          }
        }
        if (!closed || !len) {
          return false;
        }
        i = j + 2;
        continue;
      }
      const end = rest.indexOf(']', i);
      if (end < 0) {
        return false;
      }
      const seg = rest.slice(i, end);
      if (!seg.length || /['"`[.#|]/.test(seg)) {
        return false;
      }
      i = end + 1;
      continue;
    }
    return false;
  }
  return true;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
