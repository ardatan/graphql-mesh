import { batchFieldPathsFromJsonSelection } from '../refs/batch.js';
import { jsonSelectionReferencesOutsideQuotes } from '../refs/quotes.js';

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export type ConnectHttpMapping = {
  GET?: string;
  HEAD?: string;
  POST?: string;
  PUT?: string;
  PATCH?: string;
  DELETE?: string;
  headers?: Array<{ name: string; value?: string; from?: string }>;
  body?: string;
  queryParams?: string;
};

/** Path / header templates vs JSONSelection body / queryParams. */
export type ConnectHttpMappingKind = 'template' | 'jsonSelection';

export type ConnectHttpMappingEntry = {
  value: string;
  kind: ConnectHttpMappingKind;
};

/**
 * Tagged `@connect(http:)` strings. Path and header `value` use Mesh
 * `{...}` templates (quotes are literal); body / queryParams use JSONSelection.
 */
export function collectConnectHttpMappingEntries(
  http: ConnectHttpMapping | Record<string, unknown> | undefined,
): ConnectHttpMappingEntry[] {
  if (!http || typeof http !== 'object') {
    return [];
  }
  const out: ConnectHttpMappingEntry[] = [];
  for (const method of HTTP_METHODS) {
    const path = (http as Record<string, unknown>)[method];
    if (typeof path === 'string' && path.trim()) {
      out.push({ value: path, kind: 'template' });
    }
  }
  const queryParams = (http as ConnectHttpMapping).queryParams;
  if (typeof queryParams === 'string' && queryParams.trim()) {
    out.push({ value: queryParams, kind: 'jsonSelection' });
  }
  const body = (http as ConnectHttpMapping).body;
  if (typeof body === 'string' && body.trim()) {
    out.push({ value: body, kind: 'jsonSelection' });
  }
  const headers = (http as ConnectHttpMapping).headers;
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (h && typeof h === 'object' && typeof h.value === 'string' && h.value.trim()) {
        out.push({ value: h.value, kind: 'template' });
      }
    }
  }
  return out;
}

/** All string mappings under `@connect(http:)` that may reference `$batch` / `$this`. */
export function collectConnectHttpMappingStrings(
  http: ConnectHttpMapping | Record<string, unknown> | undefined,
): string[] {
  return collectConnectHttpMappingEntries(http).map(e => e.value);
}

/** `$batch` / `$this` in path/header templates (quote-insensitive) or JSONSelection. */
export function connectHttpMappingReferencesVar(
  http: ConnectHttpMapping | Record<string, unknown> | undefined,
  needle: '$batch' | '$this',
): boolean {
  return collectConnectHttpMappingEntries(http).some(entry =>
    entry.kind === 'template'
      ? httpTemplateReferencesVar(entry.value, needle)
      : jsonSelectionReferencesOutsideQuotes(entry.value, needle),
  );
}

/** `$batch` key paths across path / headers / body / queryParams. */
export function batchFieldPathsFromConnectHttp(
  http: ConnectHttpMapping | Record<string, unknown> | undefined,
): string[] {
  const paths = new Set<string>();
  for (const entry of collectConnectHttpMappingEntries(http)) {
    const source =
      entry.kind === 'template' ? httpTemplateSelectionForBatchPaths(entry.value) : entry.value;
    for (const path of batchFieldPathsFromJsonSelection(source)) {
      paths.add(path);
    }
  }
  return [...paths];
}

/**
 * URL/header templates treat quotes as literals (`ids='{$batch.id}'`). Scan for
 * `$batch` / `$this` without JSONSelection string rules.
 */
function httpTemplateReferencesVar(selection: string, needle: '$batch' | '$this'): boolean {
  for (let i = 0; i <= selection.length - needle.length; i++) {
    if (!selection.startsWith(needle, i)) {
      continue;
    }
    const before = i > 0 ? selection[i - 1]! : '';
    const after = selection[i + needle.length];
    if (/[A-Za-z0-9_$]/.test(before)) {
      continue;
    }
    if (after != null && /[A-Za-z0-9_$]/.test(after)) {
      continue;
    }
    return true;
  }
  return false;
}

/** Drop quote characters so `'{$batch.id}'` still yields `$batch.id` paths. */
function httpTemplateSelectionForBatchPaths(selection: string): string {
  return selection.replace(/['"]/g, ' ');
}
