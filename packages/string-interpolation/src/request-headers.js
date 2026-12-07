/**
 * Shared incoming-request header lookup (Fetch → plain request → plain context).
 * Used by string-interpolation `$request.headers…` and Connect `from:`.
 */

import lodashGet from 'lodash.get';

/** Normalize a header value into a multi-value array (`[]` when missing). */
export function asHeaderValueList(value) {
  if (value == null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value;
  }
  return [value];
}

/** Fetch `Headers.get()` is case-insensitive; wrap the joined string as a one-element list. */
export function headerValuesFromFetchHeaders(headers, name) {
  let value;
  try {
    value = headers.get(name);
  } catch {
    // Invalid Fetch header names (e.g. JSON Pointer suffix) are missing.
    return [];
  }
  return value == null ? [] : [value];
}

export function headerValuesFromPlainObject(headers, name) {
  if (headers == null || typeof headers !== 'object') {
    return [];
  }
  if (Object.prototype.hasOwnProperty.call(headers, name)) {
    return asHeaderValueList(headers[name]);
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      return asHeaderValueList(headers[key]);
    }
  }
  return [];
}

/** Join header value lists with `", "` (HTTP list semantics). Empty → undefined. */
export function joinHeaderValues(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return undefined;
  }
  return values.join(', ');
}

/**
 * Resolve one incoming request header as a single string for Connect `from:` /
 * similar single-value consumers.
 *
 * Order matches Mesh `$request.headers`: Fetch `context.request.headers`, then
 * plain-object `context.request.headers`, then plain `context.headers`
 * (case-insensitive). Empty Fetch strings fall through (treated as missing).
 */
export function resolveIncomingHeaderFromContext(context, headerName) {
  if (context == null || typeof context !== 'object') {
    return undefined;
  }
  const requestHeaders = context.request?.headers;
  if (requestHeaders != null && typeof requestHeaders.get === 'function') {
    const joined = joinHeaderValues(headerValuesFromFetchHeaders(requestHeaders, headerName));
    if (joined != null && joined !== '') {
      return joined;
    }
  } else if (requestHeaders != null && typeof requestHeaders === 'object') {
    const fromRequestPlain = joinHeaderValues(
      headerValuesFromPlainObject(requestHeaders, headerName),
    );
    // Match Fetch: empty joined strings are absent so context.headers can win.
    if (fromRequestPlain != null && fromRequestPlain !== '') {
      return fromRequestPlain;
    }
  }
  return joinHeaderValues(headerValuesFromPlainObject(context.headers, headerName));
}

/**
 * Case-insensitive header lookup from Fetch `Headers` (`context.request.headers`)
 * or a legacy plain-object `context.headers`. Always returns an array of values.
 * Exact `$request.headers` on resolver data wins (same as `$env` / `$context` overrides).
 */
export function getRequestHeaderValues(data, name) {
  const explicit = lodashGet(data, `$request.headers`);
  if (explicit != null) {
    if (typeof explicit.get === 'function') {
      return headerValuesFromFetchHeaders(explicit, name);
    }
    if (typeof explicit === 'object') {
      return headerValuesFromPlainObject(explicit, name);
    }
  }

  const context = data.context ?? data.$context;
  if (context == null || typeof context !== 'object') {
    return [];
  }

  const requestHeaders = context.request?.headers;
  if (requestHeaders != null && typeof requestHeaders.get === 'function') {
    const fromFetch = headerValuesFromFetchHeaders(requestHeaders, name);
    if (fromFetch.length > 0) {
      return fromFetch;
    }
    // Fall through: gateways often set plain `context.headers` while
    // `context.request` is a Fetch Request whose Headers bag may omit values
    // that were copied onto the plain object (e.g. WS upgrade / plugin inject).
  } else if (requestHeaders != null && typeof requestHeaders === 'object') {
    const fromRequestPlain = headerValuesFromPlainObject(requestHeaders, name);
    if (fromRequestPlain.length > 0) {
      return fromRequestPlain;
    }
  }

  if (context.headers != null && typeof context.headers === 'object') {
    return headerValuesFromPlainObject(context.headers, name);
  }

  return [];
}
