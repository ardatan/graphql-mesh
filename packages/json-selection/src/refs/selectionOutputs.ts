/**
 * Output field paths a Connectors `selection` produces (aliases and nesting).
 * `id: product_id` → `id`; `product_id: id` → `product_id`; `store { id }` → `store.id`.
 * Dotted sources after an alias (`product_id: data.id`) do not invent an `id` output.
 */
export function connectSelectionOutputPaths(selection: string | undefined): string[] {
  if (!selection?.trim()) {
    return [];
  }
  return collectOutputLeafPaths(selection, []).map(parts => parts.join('.'));
}

/** True when `selection` exposes `keyPath` as a selected output path (exact match). */
export function selectionIncludesOutputPath(
  selection: string | undefined,
  keyPath: string,
): boolean {
  if (!keyPath) {
    return false;
  }
  const outputs = connectSelectionOutputPaths(selection);
  return outputs.includes(keyPath);
}

function collectOutputLeafPaths(body: string, prefix: string[]): string[][] {
  const paths: string[][] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
    if (i >= body.length) {
      break;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[1]!;
    i += name.length;
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
    const outputName = name;
    if (body[i] === ':') {
      // `alias: source` — output name is the alias; consume the full source expr.
      i++;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      i = consumeSelectionSourceExpr(body, i);
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
    }
    if (body[i] === '{') {
      i++;
      let depth = 1;
      const innerStart = i;
      while (i < body.length && depth > 0) {
        if (body[i] === '{') {
          depth++;
        } else if (body[i] === '}') {
          depth--;
        }
        i++;
      }
      paths.push(
        ...collectOutputLeafPaths(body.slice(innerStart, Math.max(innerStart, i - 1)), [
          ...prefix,
          outputName,
        ]),
      );
    } else {
      paths.push([...prefix, outputName]);
    }
  }
  return paths;
}

/** Skip `data.id`, `$status`, `$->get("x")`-like sources after an alias colon. */
function consumeSelectionSourceExpr(body: string, start: number): number {
  let i = start;
  if (i >= body.length) {
    return i;
  }
  if (body[i] === '$') {
    i++;
    while (i < body.length && /[A-Za-z0-9_]/.test(body[i]!)) {
      i++;
    }
  } else {
    const ident = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!ident) {
      return i;
    }
    i += ident[1]!.length;
  }
  while (i < body.length) {
    if (body[i] === '.') {
      i++;
      const next = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
      if (!next) {
        break;
      }
      i += next[1]!.length;
      continue;
    }
    if (body[i] === '-' && body[i + 1] === '>') {
      // method chain: skip until whitespace / `{` / end (best-effort)
      i += 2;
      while (i < body.length && !/\s/.test(body[i]!) && body[i] !== '{') {
        if (body[i] === '(') {
          i++;
          let depth = 1;
          while (i < body.length && depth > 0) {
            if (body[i] === '(') depth++;
            else if (body[i] === ')') depth--;
            i++;
          }
          continue;
        }
        i++;
      }
      continue;
    }
    break;
  }
  return i;
}
