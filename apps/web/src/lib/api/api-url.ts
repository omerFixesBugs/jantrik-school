/**
 * Where the browser reaches the API: the page's own origin, under `/api` (plan C, PC-1;
 * docs/auth.md → Web client). Caddy sends `/api/*` to the API in production (stripping `/api`),
 * Next's rewrite does in development, Playwright and the perf builds (next.config.ts,
 * lib/api/rewrites.ts). A relative address follows the page, so one build serves `app.`,
 * `platform.` and a phone on the LAN with no setting. The web app itself never has a page or a
 * route handler under `/api`: it could never be reached.
 */
export const API_URL = '/api';

/**
 * An API path as the API gives it (the export's one-time link: `/institute/exports/…`), as an
 * address on this origin. Anything that is not such a path (another site, a relative path, a
 * protocol-relative `//host`) is refused, so a link can never leave the origin.
 */
export function apiAddress(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`Not a path of the API: ${JSON.stringify(path)}`);
  }
  return `${API_URL}${path}`;
}
