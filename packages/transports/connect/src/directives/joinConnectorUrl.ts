import { joinUrlPreservingPathAmpersands } from 'json-machete';

/**
 * Joins a connector path onto its `@source` base URL, keeping literal `&` in the path.
 *
 * With no base URL the path stays relative (so mocks like `fetch('pets/1')` keep working).
 * A leading slash keeps url-join@6 from reading a first segment such as `users:lookup`
 * as a URL scheme; it is stripped again afterwards.
 */
export function joinConnectorUrl(baseURL: string, path: string): string {
  if (baseURL) {
    return joinUrlPreservingPathAmpersands(baseURL, path);
  }
  return joinUrlPreservingPathAmpersands('/' + path.replace(/^\/+/, '')).replace(/^\/+/, '');
}
