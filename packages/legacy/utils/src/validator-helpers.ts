export type MeshDirectiveFailFn = (message: string, directive?: string) => void;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function checkOptionalString(
  args: Record<string, unknown>,
  directive: string,
  field: string,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  const val = args[field];
  if (val != null && typeof val !== 'string') {
    fail(`@${directive}.${field} must be a string on ${coordinate}`, directive);
  }
}

export function checkOptionalNonEmptyString(
  args: Record<string, unknown>,
  directive: string,
  field: string,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  const val = args[field];
  if (val == null) return;
  if (!isNonEmptyString(val)) {
    fail(`@${directive}.${field} must be a non-empty string on ${coordinate}`, directive);
  }
}

export function checkOptionalBoolean(
  args: Record<string, unknown>,
  directive: string,
  field: string,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  const val = args[field];
  if (val != null && typeof val !== 'boolean') {
    fail(`@${directive}.${field} must be a boolean on ${coordinate}`, directive);
  }
}
