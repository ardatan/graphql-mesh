import { batchFieldPathsFromJsonSelection } from '../refs/batch.js';
import { jsonSelectionReferencesOutsideQuotes } from '../refs/quotes.js';
import { findBalancedParenClose } from '../selection.js';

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

/** `$batch` / `$this` in path/header templates or JSONSelection body / queryParams. */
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
 * Path/header templates: scan Mesh `{...}` placeholder expressions (quotes around
 * placeholders are literal). Skip `$("...")` regions so a header value like
 * `$("literal $batch.id")` does not count as `$batch`. Bare JSONSelection
 * headers without braces still use quote-aware scanning.
 */
function httpTemplateReferencesVar(selection: string, needle: '$batch' | '$this'): boolean {
  const exprs = extractMeshTemplatePlaceholders(selection);
  if (exprs.length) {
    return exprs.some(expr => jsonSelectionReferencesOutsideQuotes(expr, needle));
  }
  return jsonSelectionReferencesOutsideQuotes(selection, needle);
}

/**
 * Collect keys from placeholder expressions so `$batch["id"]` keeps its quotes
 * for bracket normalization. Do not strip template-level quotes first.
 */
function httpTemplateSelectionForBatchPaths(selection: string): string {
  const exprs = extractMeshTemplatePlaceholders(selection);
  return exprs.length ? exprs.join(' ') : selection;
}

/**
 * Mesh `{...}` placeholders. Skips `$name(...)` call regions (quote-aware) so
 * braces inside `$("x{y")` are not treated as templates. Outer URL quotes around
 * `'{$batch.id}'` stay literal and do not hide the placeholder.
 */
function extractMeshTemplatePlaceholders(selection: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < selection.length) {
    if (selection[i] === '$') {
      i++;
      while (i < selection.length && /[A-Za-z0-9_]/.test(selection[i]!)) {
        i++;
      }
      if (selection[i] === '(') {
        const close = findBalancedParenClose(selection, i);
        i = close === -1 ? selection.length : close + 1;
      }
      continue;
    }
    if (selection[i] === '{') {
      const open = i;
      i++;
      let depth = 1;
      let inSingle = false;
      let inDouble = false;
      let escape = false;
      while (i < selection.length && depth > 0) {
        const c = selection[i]!;
        if (escape) {
          escape = false;
          i++;
          continue;
        }
        if ((inSingle || inDouble) && c === '\\') {
          escape = true;
          i++;
          continue;
        }
        if (!inDouble && c === "'") {
          inSingle = !inSingle;
          i++;
          continue;
        }
        if (!inSingle && c === '"') {
          inDouble = !inDouble;
          i++;
          continue;
        }
        if (!inSingle && !inDouble) {
          if (c === '{') depth++;
          else if (c === '}') depth--;
        }
        i++;
      }
      if (depth === 0) {
        out.push(selection.slice(open + 1, i - 1));
      }
      continue;
    }
    i++;
  }
  return out;
}
