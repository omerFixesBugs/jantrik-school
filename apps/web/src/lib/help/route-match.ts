/**
 * Which help page belongs to the screen (docs/help/README.md → In the app). The route index,
 * `public/help/bn/index.json` (scripts/build-help.mjs), maps each route pattern in the pages'
 * front matter (`/students/[id]`) to its page; the top bar's "?" shows only where one matches.
 * Kept small: it is part of every page's shell.
 */

/**
 * Route pattern (`/students/[id]`) → page (`students-profile`), or null for a screen with no page
 * that a pattern would also match (`/students/import`).
 */
export type HelpRoutes = Readonly<Record<string, string | null>>;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const segments = (path: string) => path.split('/').filter(Boolean);

/**
 * The page for `pathname`, or null. A `[param]` segment matches any one segment; where two
 * entries match, the one with a fixed segment earlier wins, as in Next (`/students/new` over
 * `/students/[id]`), and a null entry wins as any other (`/students/import`: no page).
 */
export function helpPageFor(pathname: string, routes: HelpRoutes): string | null {
  const parts = segments(pathname);
  let best: { slug: string | null; rank: string } | null = null;
  for (const [pattern, slug] of Object.entries(routes)) {
    const want = segments(pattern);
    if (want.length !== parts.length || (slug !== null && !SLUG.test(slug))) continue;
    let rank = '';
    for (let i = 0; i < want.length && rank.length === i; i++) {
      const seg = want[i]!;
      if (seg.startsWith('[') && seg.endsWith(']')) rank += '0';
      else if (seg === parts[i]) rank += '1';
    }
    if (rank.length === want.length && (!best || rank > best.rank)) best = { slug, rank };
  }
  return best?.slug ?? null;
}

/**
 * The route index. Any failure (404 in a build without the pages, as the production image is
 * today; another status; no connection; not JSON) is final and quiet: an empty index, so the "?"
 * stays hidden, nothing is retried and no error reaches React Query or a boundary.
 */
export async function fetchHelpRoutes(): Promise<HelpRoutes> {
  try {
    const res = await fetch('/help/bn/index.json');
    if (!res.ok) {
      // Cancelled, not left unread: an unread body keeps the request open (in Chromium, and so
      // Playwright's networkidle never comes: the not-found page of a build without the pages).
      await res.body?.cancel();
      return {};
    }
    const routes = ((await res.json()) as { routes?: unknown } | null)?.routes;
    return routes && typeof routes === 'object' && !Array.isArray(routes)
      ? (routes as HelpRoutes)
      : {};
  } catch {
    return {};
  }
}
