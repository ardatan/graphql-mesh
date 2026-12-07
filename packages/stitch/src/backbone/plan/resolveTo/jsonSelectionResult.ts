import {
  consumeJsonSelectionRhsExpr,
  skipJsonSelectionWs,
} from './jsonSelectionBrace.js';
import { isResolveToDottedResultSelection } from './jsonSelectionDetect.js';
import { blankQuotedRegions } from './jsonSelectionQuote.js';

const PAYLOAD_DOLLAR_PATH = /(?:\$\.|\$root\.)([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;

/**
 * Top-level `out: in` mappings from a JSON `resultSelection` (linear scan).
 * Nested mappings stay nested and are not folded into the root map.
 * Example: `name: displayName` → `{ name: 'displayName' }`.
 */
export function topLevelResultFieldMappings(selection: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!selection?.trim() || isResolveToDottedResultSelection(selection)) {
    return out;
  }
  const body = blankQuotedRegions(selection);
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === '{') {
      depth++;
      i++;
      continue;
    }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    // Only root-level `out: in` pairs (nested aliases must not rewrite root fields).
    if (depth !== 0) {
      i++;
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch || (i > 0 && !/[\s{,]/.test(body[i - 1]!))) {
      i++;
      continue;
    }
    const outKey = nameMatch[1]!;
    let j = i + outKey.length;
    while (j < body.length && /\s/.test(body[j]!)) {
      j++;
    }
    if (body[j] !== ':') {
      i = Math.max(j, i + 1);
      continue;
    }
    j++;
    while (j < body.length && /\s/.test(body[j]!)) {
      j++;
    }
    if (body[j] === '$') {
      i = j + 1;
      continue;
    }
    const inMatch = /^([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/.exec(body.slice(j));
    if (!inMatch) {
      i = j + 1;
      continue;
    }
    out[outKey] = inMatch[1]!;
    i = j + inMatch[1]!.length;
  }
  return out;
}

/**
 * Source field paths a JSON `resultSelection` reads, including nested remaps
 * under a source parent (`profile: account { name: displayName }` →
 * `account.displayName`). Linear brace-aware scan.
 */
export function remoteFieldPathsFromResultJsonSelection(selection: string | undefined): string[][] {
  if (!selection?.trim() || isResolveToDottedResultSelection(selection)) {
    return [];
  }
  return collectResultJsonSourcePaths(blankQuotedRegions(selection), []);
}

/**
 * `$.enabled` / `$root.enabled` payload paths inside an RHS expression.
 * Method args bind `@` to the transformed value (`->map`, `->filter`, …) while
 * `$` stays the enclosing payload, so `$` paths here remain outer dependencies.
 * `@` / `@.field` never match this scanner and do not add remote fields.
 */
function payloadDollarPathsInExpr(expr: string, prefix: string[]): string[][] {
  const out: string[][] = [];
  const stripped = blankQuotedRegions(expr);
  for (const m of stripped.matchAll(PAYLOAD_DOLLAR_PATH)) {
    const parts = m[1]!.split('.').filter(Boolean);
    if (parts.length) {
      out.push([...prefix, ...parts]);
    }
  }
  return out;
}

function collectResultJsonSourcePaths(body: string, prefix: string[]): string[][] {
  const paths: string[][] = [];
  let i = 0;
  while (i < body.length) {
    i = skipJsonSelectionWs(body, i);
    if (i >= body.length) {
      break;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const outKey = nameMatch[1]!;
    i += outKey.length;
    i = skipJsonSelectionWs(body, i);
    // Default: selecting `outKey` from the current payload object.
    let sourceParts: string[] | null = [...prefix, outKey];
    let extraPayloadPaths: string[][] = [];
    if (body[i] === ':') {
      i++;
      i = skipJsonSelectionWs(body, i);
      if (body[i] === '{') {
        // Synthesized object (`profile: { name: displayName }`): nested paths
        // read from the current payload, not under the output key.
        sourceParts = [...prefix];
      } else if (body[i] === '$') {
        // `$.displayName` / `$root.displayName` are payload paths; `$args` /
        // `$this` / `$context` / `$env` / `$batch` are not remote source fields.
        // Also collect `$.…` inside `->method($.arg)` on the same RHS.
        const rhsStart = i;
        i = consumeJsonSelectionRhsExpr(body, rhsStart);
        const expr = body.slice(rhsStart, i);
        const dollarPaths = payloadDollarPathsInExpr(expr, prefix);
        if (dollarPaths.length) {
          sourceParts = dollarPaths[0]!;
          extraPayloadPaths = dollarPaths.slice(1);
        } else {
          sourceParts = null;
        }
      } else {
        const rhsStart = i;
        const inMatch = /^([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/.exec(body.slice(i));
        i = consumeJsonSelectionRhsExpr(body, rhsStart);
        const expr = body.slice(rhsStart, i);
        if (inMatch) {
          sourceParts = [...prefix, ...inMatch[1]!.split('.').filter(Boolean)];
        } else {
          sourceParts = null;
        }
        // `active->and($.enabled)` must also fetch `enabled`.
        extraPayloadPaths = payloadDollarPathsInExpr(expr, prefix);
      }
      i = skipJsonSelectionWs(body, i);
    }
    if (body[i] === '{') {
      i++;
      let depth = 1;
      const innerStart = i;
      while (i < body.length && depth > 0) {
        const ch = body[i]!;
        if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
        }
        i++;
      }
      const inner = body.slice(innerStart, Math.max(innerStart, i - 1));
      if (sourceParts == null) {
        // External variable with a nested body: ignore for remote deps.
        continue;
      }
      const nested = collectResultJsonSourcePaths(inner, sourceParts);
      if (nested.length) {
        paths.push(...nested);
      } else if (sourceParts.length) {
        paths.push(sourceParts);
      }
      paths.push(...extraPayloadPaths);
    } else if (sourceParts != null) {
      paths.push(sourceParts);
      paths.push(...extraPayloadPaths);
    } else if (extraPayloadPaths.length) {
      paths.push(...extraPayloadPaths);
    }
  }
  return paths;
}

/**
 * Nested JSONSelection body under a top-level `outKey: source { ... }` or
 * `outKey { ... }` mapping, for recursive client-selection rewrites.
 */
export function nestedResultSelectionForField(
  selection: string | undefined,
  outKey: string,
): string | undefined {
  if (!selection?.trim() || isResolveToDottedResultSelection(selection)) {
    return undefined;
  }
  const body = blankQuotedRegions(selection);
  let i = 0;
  let depth = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === '{') {
      depth++;
      i++;
      continue;
    }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (depth !== 0) {
      i++;
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch || (i > 0 && !/[\s{,]/.test(body[i - 1]!))) {
      i++;
      continue;
    }
    const key = nameMatch[1]!;
    let j = i + key.length;
    while (j < body.length && /\s/.test(body[j]!)) {
      j++;
    }
    if (body[j] === ':') {
      j++;
      while (j < body.length && /\s/.test(body[j]!)) {
        j++;
      }
      if (body[j] !== '{') {
        // Consume only this mapping's source expression before an optional body.
        j = consumeJsonSelectionRhsExpr(body, j);
        while (j < body.length && /\s/.test(body[j]!)) {
          j++;
        }
      }
    }
    if (body[j] === '{') {
      j++;
      let innerDepth = 1;
      const innerStart = j;
      while (j < body.length && innerDepth > 0) {
        if (body[j] === '{') innerDepth++;
        else if (body[j] === '}') innerDepth--;
        j++;
      }
      if (key === outKey) {
        return selection.slice(innerStart, Math.max(innerStart, j - 1));
      }
      i = j;
      continue;
    }
    i = Math.max(j, i + 1);
  }
  return undefined;
}
