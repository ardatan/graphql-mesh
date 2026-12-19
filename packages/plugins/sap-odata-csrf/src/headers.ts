export function headerRecord(headers?: HeadersInit): Record<string, string> {
  // Normalize Headers / record / tuple forms the same way.
  return Object.fromEntries(new Headers(headers || {}).entries());
}

/** Drop any header whose name matches `name` case-insensitively, then set `name`. */
export function setHeaderCaseInsensitive(
  headers: Record<string, string>,
  name: string,
  value: string,
): Record<string, string> {
  const next: Record<string, string> = {};
  const lower = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower) {
      next[key] = val;
    }
  }
  next[name] = value;
  return next;
}

export function getHeaderCaseInsensitive(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      return val;
    }
  }
  return undefined;
}

/**
 * Merge Cookie headers by cookie-pair name. Later pairs replace earlier ones
 * with the same name (case-insensitive), so a refreshed SAP session cookie
 * replaces the caller's stale value instead of appending a duplicate.
 */
export function mergeCookieHeader(
  existing: string | undefined,
  fresh: string | undefined,
): string | undefined {
  if (!fresh) {
    return existing;
  }
  if (!existing) {
    return fresh;
  }
  const byName = new Map<string, string>();
  const add = (raw: string) => {
    for (const part of raw.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) {
        continue;
      }
      const eq = trimmed.indexOf('=');
      const name = (eq === -1 ? trimmed : trimmed.slice(0, eq)).trim().toLowerCase();
      byName.set(name, trimmed);
    }
  };
  add(existing);
  add(fresh);
  return [...byName.values()].join('; ');
}

export function cancelResponseBody(response: Response): void {
  try {
    response.body?.cancel().catch(() => undefined);
  } catch {
    // Best-effort: some runtimes throw if the body is already locked/consumed.
  }
}
