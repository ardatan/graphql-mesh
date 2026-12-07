/**
 * Mesh path/header templates use `{args.foo}`; Connectors use `{$args.foo}`.
 * Shared by JSON Schema / OpenAPI emit and OData Connectors emit.
 */
export function toConnectPathTemplate(path: string | undefined | null): string {
  if (path == null) {
    return '';
  }
  return String(path)
    .replace(/\{args\./g, '{$args.')
    .replace(/\{root\./g, '{$this.')
    .replace(/\{this\./g, '{$this.')
    .replace(/\{env\./g, '{$env.')
    .replace(/\{context\./g, '{$context.')
    .replace(/\{request\./g, '{$request.');
}
