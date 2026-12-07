import type { GraphQLSchema } from 'graphql';
import { topLevelJsonSelectionArgNames } from '@graphql-mesh/json-selection';
import { parentFieldPathFromRootInterpolationKey } from './config.js';
import {
  collectLeafPathsFromInlineBody,
  collectVarBraceSelections,
  peelOuterJsonSelectionObjectLocal,
} from './jsonSelectionBrace.js';
import { blankQuotedRegions, skipJsonQuotedString } from './jsonSelectionQuote.js';

const THIS_DOT_PATH = /\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;
// Capture dotted suffix after a quoted bracket key (`$this["profile"].id`).
const THIS_BRACKET_PATH = /\$this\[["']([A-Za-z_][\w]*)["']\]((?:\.[A-Za-z_][\w]*)*)/g;
const THIS_PATH_AFTER_COLON = /^\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/;
const TOP_LEVEL_ARG_NAME = /^([_A-Za-z][_0-9A-Za-z]*)/;

/** Top-level subgraph argument names declared in a JSONSelection object body. */
export function subgraphArgNamesFromJsonSelection(selection: string | undefined): string[] {
  return topLevelJsonSelectionArgNames(selection);
}

/** Map top-level subgraph argument names to parent paths declared as `arg: $this.path`. */
export function argsFromParentFromJsonSelection(
  selection: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!selection?.trim()) {
    return out;
  }
  // Linear scan at brace depth 0 (not `(?:^|[\\n\\r])\\s*…` regex) - CodeQL js/polynomial-redos.
  // Nested aliases such as `input: {\n  id: $this.authorId\n}` must not become
  // top-level `argsFromParent` entries. Peel one whole-selection `{…}` wrapper
  // so top-level entries inside an object literal are still discovered.
  const body = peelOuterJsonSelectionObjectLocal(selection);
  let i = 0;
  let depth = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === '"' || c === "'") {
      i = skipJsonQuotedString(body, i);
      continue;
    }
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
    if (i > 0 && !/[\s,{]/.test(body[i - 1]!)) {
      i++;
      continue;
    }
    const nameMatch = TOP_LEVEL_ARG_NAME.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const argName = nameMatch[1]!;
    let j = i + argName.length;
    while (j < body.length && (body[j] === ' ' || body[j] === '\t')) {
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
    const pathMatch = THIS_PATH_AFTER_COLON.exec(body.slice(j));
    if (pathMatch) {
      out[argName] = pathMatch[1]!;
      i = j + pathMatch[0].length;
      continue;
    }
    i = Math.max(j, i + 1);
  }
  return out;
}

/** Parent field paths referenced via `$this` inside a JSONSelection (plan deps). */
export function parentPathsFromJsonSelection(
  selection: string | undefined,
  schema?: GraphQLSchema,
  parentTypeName?: string,
): string[][] {
  if (!selection?.trim()) {
    return [];
  }
  // Match `$batch` deps: ignore `$this` inside quoted string literals.
  const unquoted = blankQuotedRegions(selection);
  const paths: string[][] = [];
  const addPath = (dotPath: string) => {
    const parts = dotPath.split('.').filter(Boolean);
    if (parts.length) {
      paths.push(parts);
    }
  };
  for (const m of unquoted.matchAll(THIS_DOT_PATH)) {
    addPath(m[1]!);
  }
  // Bracket keys are quoted (`$this["profile"]`); matching on the masked
  // string would blank the key and miss the dependency. Match the original,
  // then keep only hits whose `$` survived masking (outside string literals).
  for (const m of selection.matchAll(THIS_BRACKET_PATH)) {
    if (m.index != null && unquoted[m.index] === '$') {
      addPath(`${m[1]!}${m[2] ?? ''}`);
    }
  }
  // `$this { … }` and `$this.path { … }` leaves (nested under the parent path).
  for (const hit of collectVarBraceSelections(selection)) {
    if (hit.varName !== '$this') {
      continue;
    }
    for (const leaf of collectLeafPathsFromInlineBody(hit.body, hit.prefix)) {
      const fieldPath = parentFieldPathFromRootInterpolationKey(
        `root.${leaf.join('.')}`,
        schema,
        parentTypeName,
      );
      if (fieldPath?.length) {
        paths.push(fieldPath);
      } else {
        paths.push(leaf);
      }
    }
  }
  return paths;
}
