/**
 * A help page as scripts/build-help.mjs writes it (`public/help/bn/<page>.json`): the restricted
 * Markdown of docs/help/bn as a tree the help sheet draws with React elements only.
 */

/** Text, bold, a link to another help page, or a link to a screen. */
export type HelpInline =
  | string
  | { t: 'b'; c: HelpInline[] }
  | { t: 'page'; page: string; c: HelpInline[] }
  | { t: 'route'; href: string; c: HelpInline[] };

export type HelpBlock =
  | { t: 'h2' | 'h3' | 'p'; c: HelpInline[] }
  | { t: 'ul'; items: HelpInline[][] }
  | { t: 'ol'; start?: number; items: HelpInline[][] };

export interface HelpPage {
  slug: string;
  title: string;
  updated: string | null;
  /** The day a person walked the page through in the app; null: a draft. */
  verified: string | null;
  blocks: HelpBlock[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown) => (typeof v === 'string' && DAY.test(v) ? v : null);

/** The page, or a rejection the sheet shows in words (never a broken screen). */
export async function fetchHelpPage(slug: string): Promise<HelpPage> {
  const res = await fetch(`/help/bn/${encodeURIComponent(slug)}.json`);
  if (!res.ok) {
    // Never left unread (see fetchHelpRoutes).
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`help page ${slug}: ${res.status}`);
  }
  const page = (await res.json()) as Partial<HelpPage> | null;
  if (typeof page?.title !== 'string' || !Array.isArray(page.blocks)) {
    throw new Error(`help page ${slug}: not a page`);
  }
  return {
    slug,
    title: page.title,
    updated: day(page.updated),
    verified: day(page.verified),
    blocks: page.blocks,
  };
}
