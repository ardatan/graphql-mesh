/**
 * Plan-time `valueKeyField` inference from an unambiguous single-field `@key`
 * on the batch result type, when the batch join key means the same field.
 */

import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  Kind,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';
import { getDirectiveExtensions, parseSelectionSet } from '@graphql-tools/utils';
import { namedTypeAtResolveToResultPath } from './config.js';
import { subgraphArgNamesFromJsonSelection } from './jsonSelection/index.js';

type KeyDirectiveApp = {
  fields?: string;
  selectionSet?: string;
};

type IsDirectiveApp = {
  field?: string;
};

/** Last segment of a dotted parent join path (`author.id` → `id`). */
export function joinKeyLeafName(keyFieldPath: string | undefined): string | undefined {
  if (!keyFieldPath?.trim()) {
    return undefined;
  }
  const parts = keyFieldPath.split('.').filter(p => p.length > 0);
  return parts.length ? parts[parts.length - 1] : undefined;
}

/**
 * Single field name from Federation `@key(fields:)` / stitch `@key(selectionSet:)`.
 * Returns undefined when missing, composite, nested, or when more than one distinct
 * single-field `@key` is declared on the type.
 */
export function singleFieldEntityKeyName(
  type: GraphQLNamedType | undefined | null,
  schema?: GraphQLSchema,
): string | undefined {
  if (type == null || (!isObjectType(type) && !isInterfaceType(type))) {
    return undefined;
  }
  const apps = collectKeyDirectiveApps(type, schema);
  if (!apps.length) {
    return undefined;
  }
  const fields = new Set<string>();
  for (const app of apps) {
    const one = singleFieldFromKeyApp(app);
    if (!one) {
      return undefined;
    }
    fields.add(one);
  }
  return fields.size === 1 ? [...fields][0] : undefined;
}

function collectKeyDirectiveApps(
  type: GraphQLNamedType,
  schema?: GraphQLSchema,
): KeyDirectiveApp[] {
  const fromExt = getDirectiveExtensions(type as any, schema as any)?.key as
    KeyDirectiveApp[] | undefined;
  if (fromExt?.length) {
    return fromExt;
  }
  const out: KeyDirectiveApp[] = [];
  for (const d of type.astNode?.directives ?? []) {
    if (d.name.value !== 'key') {
      continue;
    }
    const app: KeyDirectiveApp = {};
    for (const arg of d.arguments ?? []) {
      if (arg.value.kind === Kind.STRING) {
        if (arg.name.value === 'fields') {
          app.fields = arg.value.value;
        } else if (arg.name.value === 'selectionSet') {
          app.selectionSet = arg.value.value;
        }
      }
    }
    out.push(app);
  }
  return out;
}

function singleFieldFromKeyApp(app: KeyDirectiveApp): string | undefined {
  if (typeof app.fields === 'string' && app.fields.trim()) {
    const trimmed = app.fields.trim();
    // Nested / selection-set forms in `fields` are composite for this inferer.
    if (/[{}]/.test(trimmed)) {
      return undefined;
    }
    const parts = trimmed.split(/\s+/).filter(Boolean);
    return parts.length === 1 ? parts[0] : undefined;
  }
  if (typeof app.selectionSet === 'string' && app.selectionSet.trim()) {
    try {
      const sel = parseSelectionSet(app.selectionSet, { noLocation: true });
      if (sel.selections.length !== 1) {
        return undefined;
      }
      const only = sel.selections[0]!;
      if (only.kind !== Kind.FIELD || only.name.value === '__typename') {
        return undefined;
      }
      if (only.selectionSet?.selections?.length) {
        return undefined;
      }
      return only.name.value;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isFieldPathOnEntityKey(isField: string, entityKeyField: string): boolean {
  const trimmed = isField.trim();
  if (!trimmed || /[{}()|]/.test(trimmed)) {
    return false;
  }
  const parts = trimmed.split('.').filter(p => p.length > 0);
  if (!parts.length || parts.some(p => !p)) {
    return false;
  }
  // Plain `@is(field: "id")` or a path whose leaf is the entity key.
  return parts.length === 1
    ? parts[0] === entityKeyField
    : parts[parts.length - 1] === entityKeyField;
}

function argIsLinkedToEntityKey(
  field: GraphQLField<any, any>,
  argName: string,
  entityKeyField: string,
  schema: GraphQLSchema,
): boolean {
  const arg = field.args.find(a => a.name === argName);
  if (!arg) {
    return false;
  }
  const isApps = getDirectiveExtensions(arg as any, schema as any)?.is as
    IsDirectiveApp[] | undefined;
  if (!isApps?.length) {
    // Federation @lookup name match: argument name equals the entity key field.
    const fieldDirs = getDirectiveExtensions(field as any, schema as any);
    const hasLookup = Boolean((fieldDirs as any)?.lookup?.length);
    return hasLookup && argName === entityKeyField;
  }
  return isApps.some(
    app => typeof app?.field === 'string' && isFieldPathOnEntityKey(app.field, entityKeyField),
  );
}

/**
 * True when the batch join key means the same thing as `entityKeyField`:
 * same leaf name as `keyField` / `$batch.<field>`, or a keys-receiving source
 * argument linked via `@is` / `@lookup` name match.
 */
export function batchJoinMeansEntityKey(opts: {
  keyField?: string;
  keysArg?: string;
  sourceArgsJsonSelection?: string;
  sourceField: GraphQLField<any, any> | undefined;
  entityKeyField: string;
  sourceSchema: GraphQLSchema;
}): boolean {
  const leaf = joinKeyLeafName(opts.keyField);
  if (leaf && leaf === opts.entityKeyField) {
    return true;
  }
  if (!opts.sourceField) {
    return false;
  }
  const argNames = new Set<string>();
  if (opts.keysArg?.trim()) {
    argNames.add(opts.keysArg.trim().split('.')[0]!);
  }
  for (const name of subgraphArgNamesFromJsonSelection(opts.sourceArgsJsonSelection)) {
    argNames.add(name);
  }
  for (const argName of argNames) {
    if (argIsLinkedToEntityKey(opts.sourceField, argName, opts.entityKeyField, opts.sourceSchema)) {
      return true;
    }
  }
  return false;
}

export type InferResolveToValueKeyFieldOpts = {
  /** Explicit `@resolveTo(valueKeyField:)` always wins when set. */
  explicit?: string;
  keyField?: string;
  keysArg?: string;
  sourceArgsJsonSelection?: string;
  sourceSchema: GraphQLSchema;
  sourceTypeName: string;
  sourceFieldName: string;
  resultPath?: string;
  resultType?: string;
};

/**
 * Fill plan `valueKeyField` from an unambiguous single-field `@key` on the
 * subgraph result type when the batch join key means that field. Otherwise
 * leave unset (positional rematch). Never errors on ambiguity.
 */
export function inferResolveToValueKeyField(
  opts: InferResolveToValueKeyFieldOpts,
): string | undefined {
  if (opts.explicit?.trim()) {
    return opts.explicit.trim();
  }
  const sourceType = opts.sourceSchema.getType(opts.sourceTypeName);
  if (!sourceType || (!isObjectType(sourceType) && !isInterfaceType(sourceType))) {
    return undefined;
  }
  const sourceField = sourceType.getFields()[opts.sourceFieldName];
  if (!sourceField) {
    return undefined;
  }
  let resultNamed: GraphQLNamedType | undefined | null;
  if (opts.resultType?.trim()) {
    resultNamed = opts.sourceSchema.getType(opts.resultType.trim()) ?? undefined;
  } else {
    resultNamed = namedTypeAtResolveToResultPath(sourceField.type, opts.resultPath);
  }
  if (!resultNamed) {
    resultNamed = getNamedType(sourceField.type);
  }
  const entityKeyField = singleFieldEntityKeyName(resultNamed, opts.sourceSchema);
  if (!entityKeyField) {
    return undefined;
  }
  if (
    !batchJoinMeansEntityKey({
      keyField: opts.keyField,
      keysArg: opts.keysArg,
      sourceArgsJsonSelection: opts.sourceArgsJsonSelection,
      sourceField,
      entityKeyField,
      sourceSchema: opts.sourceSchema,
    })
  ) {
    return undefined;
  }
  return entityKeyField;
}
