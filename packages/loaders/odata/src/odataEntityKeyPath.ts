/**
 * OData entity key URL shape for `@connect` path templates.
 *
 * - `path`: historical Mesh / key-as-segment form `/EntitySet/{key}/`
 * - `parentheses`: OData protocol / SAP S/4 form `/EntitySet('key')` or `/EntitySet(1)`
 *
 * @see https://docs.oasis-open.org/odata/odata/v4.01/odata-v4.01-part1-protocol.html#sec_Entity
 */
export type ODataEntityKeyFormat = 'path' | 'parentheses';

/**
 * Edm types whose key literals are quoted in OData parentheses form
 * (`EntitySet('key')`). Numerics stay unquoted (`EntitySet(1)`).
 */
export function odataKeyLiteralNeedsQuotes(identifierFieldTypeRef?: string): boolean {
  if (!identifierFieldTypeRef) {
    // Unknown: quote (safer for SAP-style string keys).
    return true;
  }
  const t = identifierFieldTypeRef.includes('.')
    ? identifierFieldTypeRef.slice(identifierFieldTypeRef.lastIndexOf('.') + 1)
    : identifierFieldTypeRef;
  switch (t) {
    case 'String':
    case 'Guid':
    case 'Binary':
    case 'Date':
    case 'DateTimeOffset':
    case 'TimeOfDay':
    case 'Duration':
      return true;
    default:
      return false;
  }
}

/**
 * Build a Connectors HTTP path template for an entity keyed by one property.
 *
 * @param trailingSlash Only applies to `path` format (historical Mesh entity GETs).
 *   Parentheses form never adds a trailing slash.
 */
export function odataEntityKeyHttpPath(opts: {
  entitySetName: string;
  keyField: string;
  keyRoot: 'args' | 'this';
  identifierFieldTypeRef?: string;
  format?: ODataEntityKeyFormat;
  trailingSlash?: boolean;
}): string {
  const format = opts.format ?? 'path';
  const placeholder = `{$${opts.keyRoot}.${opts.keyField}}`;
  if (format === 'parentheses') {
    const quoted = odataKeyLiteralNeedsQuotes(opts.identifierFieldTypeRef);
    return quoted
      ? `/${opts.entitySetName}('${placeholder}')`
      : `/${opts.entitySetName}(${placeholder})`;
  }
  const slash = opts.trailingSlash === false ? '' : '/';
  return `/${opts.entitySetName}/${placeholder}${slash}`;
}
