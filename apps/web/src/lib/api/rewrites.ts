/**
 * Next's rewrite of `/api/*` to the API (plan C, C2), used by next.config.ts. Development,
 * Playwright and the perf builds reach the API through it, as production does through Caddy,
 * which strips `/api` the same way: the API sees the paths it always had.
 *
 * - `beforeFiles`: checked before the app's own pages, as Caddy sends every `/api` path to the
 *   API whatever the web app holds.
 * - `JANTRIK_API_UPSTREAM` (optional, an http origin): the API to send to; default the API's
 *   development port. The perf A/B serves two builds, each with its own API.
 * - Never in the production image (`NEXT_OUTPUT=standalone`): Caddy answers `/api` there, and an
 *   image built with `JANTRIK_API_UPSTREAM` is refused.
 *
 * How it differs from Caddy (Next 16's proxy): it sends the API's own Host and the browser's as
 * X-Forwarded-Host (so the API trusts this machine: `TRUST_PROXY=loopback`), and gives up on a
 * request after 30 s.
 */

type Rewrite = { source: string; destination: string };

const DEFAULT_UPSTREAM = 'http://localhost:4000';

export function apiRewrites(env: {
  NEXT_OUTPUT?: string | undefined;
  JANTRIK_API_UPSTREAM?: string | undefined;
}): { beforeFiles: Rewrite[] } | [] {
  // A blank value (`JANTRIK_API_UPSTREAM=` in an .env) names nothing.
  const upstream = env.JANTRIK_API_UPSTREAM?.trim() || undefined;
  if (env.NEXT_OUTPUT === 'standalone') {
    if (upstream !== undefined) {
      throw new Error(
        'JANTRIK_API_UPSTREAM must not be set for the production image: Caddy sends /api to the API there',
      );
    }
    return [];
  }
  return {
    beforeFiles: [
      { source: '/api/:path*', destination: `${upstreamOrigin(upstream)}/:path*` },
    ],
  };
}

/** The upstream as an http(s) origin (no path, query or login), else an error. */
function upstreamOrigin(value: string | undefined): string {
  if (value === undefined) return DEFAULT_UPSTREAM;
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (
    !url ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `JANTRIK_API_UPSTREAM must be the API's http origin (e.g. http://localhost:4000), not ${JSON.stringify(value)}`,
    );
  }
  return url.origin;
}
