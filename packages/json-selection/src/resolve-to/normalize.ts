/**
 * Shared `@resolveTo` argument normalizer: short names (`subgraph`, `coordinate`,
 * `args`) alias the classic `sourceName` / `sourceTypeName`+`sourceFieldName` /
 * `sourceArgs` forms. Callers plan and validate against the classic field names
 * so old and new syntax produce identical configs.
 */

const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;

export type ResolveToNormalizedConfig = {
  sourceName?: string;
  sourceTypeName?: string;
  sourceFieldName?: string;
  sourceArgs?: unknown;
  additionalArgs?: unknown;
  result?: string;
  resultSelection?: string;
  sourceSelectionSet?: string;
  requiredSelectionSet?: string;
  resultType?: string;
  keyField?: string;
  keysArg?: string;
  valueKeyField?: string;
  pubsubTopic?: string;
  filterBy?: string;
};

export type NormalizeResolveToResult = {
  /** Classic-shaped config when normalization succeeds (may still lack required fields). */
  config: ResolveToNormalizedConfig | null;
  /** Human-readable diagnostics; empty when the aliases parse cleanly. */
  errors: string[];
};

/**
 * Parse a plain schema coordinate `Type.field` (GraphQL.js schema coordinates).
 * Rejects bare types, argumented fields, and directive forms.
 */
export function parseResolveToCoordinate(
  coordinate: string,
): { typeName: string; fieldName: string } | null {
  const trimmed = coordinate.trim();
  if (!trimmed) {
    return null;
  }
  // Reject directive coordinates and anything with whitespace / parens / @.
  if (/[@\s(),:]/.test(trimmed)) {
    return null;
  }
  const dot = trimmed.indexOf('.');
  if (dot <= 0 || dot !== trimmed.lastIndexOf('.')) {
    return null;
  }
  const typeName = trimmed.slice(0, dot);
  const fieldName = trimmed.slice(dot + 1);
  if (!GRAPHQL_NAME.test(typeName) || !GRAPHQL_NAME.test(fieldName)) {
    return null;
  }
  return { typeName, fieldName };
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Normalize raw `@resolveTo` argument bags (directive extensions or join__directive
 * args) onto classic `sourceName` / `sourceTypeName` / `sourceFieldName` /
 * `sourceArgs`. Conflicts between an old name and its new counterpart are errors.
 */
export function normalizeResolveToArgs(
  raw: Record<string, unknown> | null | undefined,
  locationLabel: string,
): NormalizeResolveToResult {
  const errors: string[] = [];
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { config: null, errors };
  }

  const subgraph = asOptionalString(raw.subgraph);
  const sourceName = asOptionalString(raw.sourceName);
  if (subgraph != null && sourceName != null) {
    errors.push(`@resolveTo on ${locationLabel} sets both subgraph and sourceName; use one`);
  }

  const coordinate = asOptionalString(raw.coordinate);
  const sourceTypeName = asOptionalString(raw.sourceTypeName);
  const sourceFieldName = asOptionalString(raw.sourceFieldName);
  if (coordinate != null && (sourceTypeName != null || sourceFieldName != null)) {
    errors.push(
      `@resolveTo on ${locationLabel} sets both coordinate and sourceTypeName/sourceFieldName; use one`,
    );
  }

  let resolvedTypeName = sourceTypeName;
  let resolvedFieldName = sourceFieldName;
  if (coordinate != null && sourceTypeName == null && sourceFieldName == null) {
    const parsed = parseResolveToCoordinate(coordinate);
    if (!parsed) {
      errors.push(
        `@resolveTo on ${locationLabel} has invalid coordinate "${coordinate}"; expected Type.field`,
      );
    } else {
      resolvedTypeName = parsed.typeName;
      resolvedFieldName = parsed.fieldName;
    }
  }

  const hasArgs = Object.prototype.hasOwnProperty.call(raw, 'args');
  const hasSourceArgs = Object.prototype.hasOwnProperty.call(raw, 'sourceArgs');
  if (hasArgs && hasSourceArgs) {
    errors.push(`@resolveTo on ${locationLabel} sets both args and sourceArgs; use one`);
  }
  const sourceArgs = hasArgs && !hasSourceArgs ? raw.args : raw.sourceArgs;

  if (errors.length) {
    return { config: null, errors };
  }

  const config: ResolveToNormalizedConfig = {
    sourceName: subgraph ?? sourceName,
    sourceTypeName: resolvedTypeName,
    sourceFieldName: resolvedFieldName,
    sourceArgs,
    additionalArgs: raw.additionalArgs,
    result: asOptionalString(raw.result),
    resultSelection: asOptionalString(raw.resultSelection),
    sourceSelectionSet: asOptionalString(raw.sourceSelectionSet),
    requiredSelectionSet: asOptionalString(raw.requiredSelectionSet),
    resultType: asOptionalString(raw.resultType),
    keyField: asOptionalString(raw.keyField),
    keysArg: asOptionalString(raw.keysArg),
    valueKeyField: asOptionalString(raw.valueKeyField),
    pubsubTopic: asOptionalString(raw.pubsubTopic),
    filterBy: asOptionalString(raw.filterBy),
  };
  return { config, errors };
}
