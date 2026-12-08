/**
 * Output field paths a Connectors `selection` produces (aliases and nesting).
 * `id: product_id` → `id`; `product_id: id` → `product_id`; `store { id }` → `store.id`.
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
      // `alias: source` — output name is the alias (left).
      i++;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      const src = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
      if (src) {
        i += src[1]!.length;
        while (i < body.length && /\s/.test(body[i]!)) {
          i++;
        }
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
