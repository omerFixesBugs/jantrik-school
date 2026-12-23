/**
 * Which help page belongs to the screen (docs/help/README.md → In the app). The route index,
 * `public/help/bn/index.json` (scripts/build-help.mjs), maps each route pattern in the pages'
 * front matter (`/students/[id]`) to its page; the top bar's "?" shows only where one matches.
 * Kept small: it is part of every page's shell.
 */

/** Route pattern (`/students/[id]`) → page (`students-profile`). */
export type HelpRoutes = Readonly<Record<string, string>>;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const segments = (path: string) => path.split('/').filter(Boolean);

/**
 * The page for `pathname`, or null. A `[param]` segment matches any one segment; where two
 * patterns match, the one with a fixed segment earlier wins, as in Next (`/students/new` over
 * `/students/[id]`).
 */
export function helpPageFor(pathname: string, routes: HelpRoutes): string | null {
  const parts = segments(pathname);
  let best: { slug: string; rank: string } | null = null;
  for (const [pattern, slug] of Object.entries(routes)) {
    const want = segments(pattern);
    if (want.length !== parts.length || !SLUG.test(slug)) continue;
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

/** The route index, or a rejection (the button then stays hidden). */
export async function fetchHelpRoutes(): Promise<HelpRoutes> {
  const res = await fetch('/help/bn/index.json');
  if (!res.ok) throw new Error(`help index: ${res.status}`);
  const body = (await res.json()) as { routes?: unknown };
  const routes = body?.routes;
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) {
    throw new Error('help index: no routes');
  }
  return routes as HelpRoutes;
}
