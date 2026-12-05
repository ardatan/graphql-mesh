import type { GraphQLSchema } from 'graphql';
import { applySelection, type ConnectSelectionExtras } from '@graphql-mesh/transport-connect/selection';
import { parentFieldPathFromRootInterpolationKey } from './config.js';

const BATCH_KEYS_SIMPLE =
  /^(?:\$this\.)?([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)$/;
const TOP_LEVEL_ARG_KEY = /(?:^|[\n\r])\s*([_A-Za-z][_0-9A-Za-z]*)\s*:/g;
const THIS_DOT_PATH = /\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;
const THIS_INLINE_FIELDS = /\$this\s*\{([^}]*)\}/g;
const ARG_FROM_THIS_DOT =
  /([_A-Za-z][_0-9A-Za-z]*)\s*:\s*\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;

export type ResolveToBatchJoinMapping = {
  keys?: string;
  arg?: string;
  value?: string;
};

export function resolveToSelectionVars(resolverData: Record<string, any>): NonNullable<
  ConnectSelectionExtras['vars']
> {
  return {
    args: resolverData.args ?? Object.create(null),
    thisValue: resolverData.root,
    env: resolverData.env ?? Object.create(null),
    context: resolverData.context,
  };
}

/** Evaluate a Connectors-style JSONSelection for `@resolveTo` (args or result mapping). */
export function applyResolveToJsonSelection(
  selection: string | undefined,
  resolverData: Record<string, any>,
  payloadRoot: unknown = Object.create(null),
): unknown {
  if (selection == null || !String(selection).trim()) {
    return undefined;
  }
  return applySelection(String(selection).trim(), payloadRoot, {
    vars: resolveToSelectionVars(resolverData),
  });
}

/**
 * When `batch.keys` is a simple `$this.path` or dotted path, map to classic
 * `keyField`. Otherwise keep the full JSONSelection on `keyKeysSelection`.
 */
export function simpleKeyFieldFromBatchKeys(keys: string | undefined): string | undefined {
  if (keys == null || !keys.trim()) {
    return undefined;
  }
  const trimmed = keys.trim();
  if (/[\n{}]|->|\$\(/.test(trimmed)) {
    return undefined;
  }
  const m = trimmed.match(BATCH_KEYS_SIMPLE);
  return m ? m[1] : undefined;
}

/** Top-level subgraph argument names declared in a JSONSelection object body. */
export function subgraphArgNamesFromJsonSelection(selection: string | undefined): string[] {
  if (!selection?.trim()) {
    return [];
  }
  const names = new Set<string>();
  const body = selection.trim();
  TOP_LEVEL_ARG_KEY.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOP_LEVEL_ARG_KEY.exec(body))) {
    names.add(m[1]!);
  }
  return [...names];
}

/** Map subgraph argument names to parent paths declared as `arg: $this.path`. */
export function argsFromParentFromJsonSelection(
  selection: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!selection?.trim()) {
    return out;
  }
  for (const m of selection.matchAll(ARG_FROM_THIS_DOT)) {
    out[m[1]!] = m[2]!;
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
  const paths: string[][] = [];
  const addPath = (dotPath: string) => {
    const parts = dotPath.split('.').filter(Boolean);
    if (parts.length) {
      paths.push(parts);
    }
  };
  for (const m of selection.matchAll(THIS_DOT_PATH)) {
    addPath(m[1]!);
  }
  for (const m of selection.matchAll(THIS_INLINE_FIELDS)) {
    const inner = m[1] ?? '';
    for (const field of inner.split(/\s+/).filter(Boolean)) {
      const fieldPath = parentFieldPathFromRootInterpolationKey(`root.${field}`, schema, parentTypeName);
      if (fieldPath?.length) {
        paths.push(fieldPath);
      } else {
        addPath(field);
      }
    }
  }
  return paths;
}

/** Merge `batch { keys, arg, value }` onto a classic resolveTo config shape. */
export function expandResolveToBatchMapping<
  T extends {
    keyField?: string;
    keysArg?: string;
    valueKeyField?: string;
    keyKeysSelection?: string;
    batch?: ResolveToBatchJoinMapping;
  },
>(config: T): T {
  const batch = config.batch;
  if (!batch || typeof batch !== 'object') {
    return config;
  }
  const out = { ...config };
  if (typeof batch.arg === 'string' && batch.arg.length) {
    out.keysArg = out.keysArg ?? batch.arg;
  }
  if (typeof batch.value === 'string' && batch.value.length) {
    out.valueKeyField = out.valueKeyField ?? batch.value;
  }
  if (typeof batch.keys === 'string' && batch.keys.length) {
    const simple = simpleKeyFieldFromBatchKeys(batch.keys);
    if (simple) {
      out.keyField = out.keyField ?? simple;
    } else {
      out.keyKeysSelection = batch.keys;
    }
  }
  return out;
}