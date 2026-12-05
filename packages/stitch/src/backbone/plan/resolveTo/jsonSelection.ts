import type { GraphQLSchema } from 'graphql';
import {
  applySelection,
  type ConnectSelectionExtras,
} from '@graphql-mesh/transport-connect/selection';
import { parentFieldPathFromRootInterpolationKey } from './config.js';

const TOP_LEVEL_ARG_KEY = /(?:^|[\n\r])\s*([_A-Za-z][_0-9A-Za-z]*)\s*:/g;
const THIS_DOT_PATH = /\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;
const THIS_INLINE_FIELDS = /\$this\s*\{([^}]*)\}/g;
const ARG_FROM_THIS_DOT =
  /([_A-Za-z][_0-9A-Za-z]*)\s*:\s*\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;
const BATCH_SIMPLE_PATH = /\$batch\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/;

export function isResolveToJsonSourceArgs(sourceArgs: unknown): sourceArgs is string {
  return typeof sourceArgs === 'string' && sourceArgs.trim().length > 0;
}

export function resolveToJsonSourceArgsUsesBatch(selection: string): boolean {
  return /\$batch\b/.test(selection);
}

export function resolveToJsonSourceArgsUsesThis(selection: string): boolean {
  return /\$this\b/.test(selection);
}

/** Parent join-key path inferred from the first simple `$batch.path` reference. */
export function joinKeyFieldFromBatchSourceArgs(selection: string | undefined): string | undefined {
  if (!selection?.trim()) {
    return undefined;
  }
  const m = selection.trim().match(BATCH_SIMPLE_PATH);
  return m ? m[1] : undefined;
}

export function validateResolveToJsonSourceArgsMix(
  selection: string,
  locationLabel: string,
  errors: string[],
): void {
  if (resolveToJsonSourceArgsUsesBatch(selection) && resolveToJsonSourceArgsUsesThis(selection)) {
    errors.push(
      `@resolveTo on ${locationLabel} mixes $this and $batch in sourceArgs JSONSelection`,
    );
  }
}

/** When `$batch` is a parent list, `$batch.field` collects that field from each parent. */
export function resolveToBatchVar(parents: Record<string, any>[]): Record<string, any> {
  return new Proxy(parents, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop.length > 0 && !/^\d+$/.test(prop)) {
        const out: any[] = [];
        for (const item of target) {
          out.push(item?.[prop]);
        }
        return out;
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as Record<string, any>;
}

export function resolveToSelectionVars(
  resolverData: Record<string, any>,
  batch?: unknown,
): NonNullable<ConnectSelectionExtras['vars']> {
  const vars: NonNullable<ConnectSelectionExtras['vars']> = {
    args: resolverData.args ?? Object.create(null),
    thisValue: resolverData.root,
    env: resolverData.env ?? Object.create(null),
    context: resolverData.context,
  };
  if (batch !== undefined) {
    vars.batch = Array.isArray(batch)
      ? resolveToBatchVar(batch as Record<string, any>[])
      : (batch as Record<string, any>);
  }
  return vars;
}

/** Evaluate a Connectors-style JSONSelection for `@resolveTo` (args or result mapping). */
export function applyResolveToJsonSelection(
  selection: string | undefined,
  resolverData: Record<string, any>,
  payloadRoot: unknown = Object.create(null),
  batch?: unknown,
): unknown {
  if (selection == null || !String(selection).trim()) {
    return undefined;
  }
  return applySelection(String(selection).trim(), payloadRoot, {
    vars: resolveToSelectionVars(resolverData, batch),
  });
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
      const fieldPath = parentFieldPathFromRootInterpolationKey(
        `root.${field}`,
        schema,
        parentTypeName,
      );
      if (fieldPath?.length) {
        paths.push(fieldPath);
      } else {
        addPath(field);
      }
    }
  }
  return paths;
}
