import {
  applySelection,
  projectBatchVar,
  type JSONSelectionExtras,
} from '@graphql-mesh/json-selection';

/** Re-export shared `$batch` list projection (Connect + `@resolveTo`). */
export { projectBatchVar as resolveToBatchVar } from '@graphql-mesh/json-selection';

export function resolveToSelectionVars(
  resolverData: Record<string, any>,
  batch?: unknown,
): NonNullable<JSONSelectionExtras['vars']> {
  const vars: NonNullable<JSONSelectionExtras['vars']> = {
    args: resolverData.args ?? Object.create(null),
    thisValue: resolverData.root,
    env: resolverData.env ?? Object.create(null),
    context: resolverData.context,
  };
  if (batch !== undefined) {
    vars.batch = Array.isArray(batch)
      ? projectBatchVar(batch as Record<string, any>[])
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
