/**
 * The help pages' converter (docs/help/README.md → In the app): a page in `docs/help/bn/` becomes
 * a small JSON tree the app's help sheet draws with React elements, never as HTML.
 *
 * Only a restricted Markdown is understood: `##` and `###` headings, paragraphs, numbered and
 * bulleted lists, `**bold**`, and links to another help page (`glossary.md`) or to a screen
 * (`/attendance`). Everything else stays plain text: raw HTML (a `<script>` is just its letters),
 * tables, quotes, code, other headings and any other link (a website, `javascript:`). Each such
 * thing is reported as a warning; the test over the real pages allows none.
 *
 * Each page's `routes` must be screens of the app (a `page.tsx` under `src/app`). The route index
 * maps them to the page, and maps every other screen that a page's pattern would also match
 * (`/students/import` beside `/students/[id]`) to no page, so it never shows the wrong one.
 *
 * Plain ESM with no dependency: build-help.mjs runs it before `next dev` and `next build`.
 */

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { isScreenHref } from '../src/lib/help/screen-link.mjs';

/**
 * @typedef {string | { t: 'b', c: Inline[] } | { t: 'page', page: string, c: Inline[] }
 *   | { t: 'route', href: string, c: Inline[] }} Inline
 * @typedef {{ t: 'h2' | 'h3' | 'p', c: Inline[] } | { t: 'ul', items: Inline[][] }
 *   | { t: 'ol', start?: number, items: Inline[][] }} Block
 * @typedef {{ slug: string, title: string, updated: string | null, verified: string | null,
 *   blocks: Block[] }} HelpPage
 * @typedef {{ routes: Record<string, string | null> }} HelpIndex
 */

/** A page's file name without `.md`: lower-case words joined by hyphens. */
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A screen's route as Next names it: static segments and `[param]` segments. */
export const ROUTE = /^(?:\/(?:[a-z0-9]+(?:-[a-z0-9]+)*|\[[A-Za-z][A-Za-z0-9]*\]))+$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` that names a real day. */
export function isDay(value) {
  const m = typeof value === 'string' ? DATE.exec(value) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

const unquote = (s) => {
  const v = s.trim();
  if (v.length >= 2 && (v[0] === "'" || v[0] === '"') && v.at(-1) === v[0]) return v.slice(1, -1);
  return v;
};

/** `[a, 'b', "c, d"]` → ['a', 'b', 'c, d'] (commas inside quotes stay). */
function flowList(value) {
  const inner = value.trim().slice(1, -1);
  const items = [];
  let cur = '';
  let quote = '';
  for (const ch of inner) {
    if (quote) {
      if (ch === quote) quote = '';
      cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      items.push(cur);
      cur = '';
    } else cur += ch;
  }
  items.push(cur);
  return items.map(unquote).filter((s) => s !== '');
}

/**
 * The front matter between the first two `---` lines: `key: value`, `key: [a, b]` (also over
 * several lines, as Prettier wraps it) and `key:` followed by `- item` lines. Throws when there is
 * none.
 *
 * @returns {{ fields: Record<string, string | string[]>, body: string, bodyLine: number }}
 */
export function splitFrontMatter(text) {
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  if (lines[0] !== '---') throw new Error('no front matter (the page must start with ---)');
  const end = lines.indexOf('---', 1);
  if (end < 0) throw new Error('the front matter has no closing ---');
  /** @type {[string, string[]][]} */
  const raw = [];
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const m = /^([A-Za-z][\w-]*):(.*)$/.exec(line);
    if (m) raw.push([m[1], [m[2]]]);
    else if (/^\s/.test(line) && raw.length > 0) raw.at(-1)[1].push(line);
    else throw new Error(`front matter line not understood: "${line.trim()}"`);
  }
  /** @type {Record<string, string | string[]>} */
  const fields = {};
  for (const [key, parts] of raw) {
    if (key in fields) throw new Error(`"${key}" appears twice in the front matter`);
    const rest = parts.slice(1).map((p) => p.trim());
    const first = parts[0].trim();
    if (first === '' && rest.length > 0 && rest.every((p) => p.startsWith('- '))) {
      fields[key] = rest.map((p) => unquote(p.slice(2)));
      continue;
    }
    const value = [first, ...rest].join(' ').trim();
    if (value.startsWith('[')) {
      if (!value.endsWith(']')) throw new Error(`"${key}": a list must end with ]`);
      fields[key] = flowList(value);
    } else fields[key] = unquote(value);
  }
  return { fields, body: lines.slice(end + 1).join('\n'), bodyLine: end + 2 };
}

/** Plain strings next to each other become one. */
function merge(nodes) {
  /** @type {Inline[]} */
  const out = [];
  for (const n of nodes) {
    if (typeof n === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += n;
    else if (n !== '') out.push(n);
  }
  return out;
}

/** `[label](href)` starting at `i`, or null. The label has no `]`; the href no space or `)`. */
function linkAt(src, i) {
  const close = src.indexOf(']', i + 1);
  if (close < 0 || src[close + 1] !== '(') return null;
  const end = src.indexOf(')', close + 2);
  if (end < 0) return null;
  const href = src.slice(close + 2, end).trim();
  if (href === '' || /\s/.test(href)) return null;
  return { label: src.slice(i + 1, close), href, end: end + 1 };
}

const HELP_LINK = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.md(?:#[\w-]*)?$/;

/**
 * One line of text (or a paragraph joined into one) as inline nodes.
 *
 * @param {string} src
 * @param {{ pages: Set<string>, warn: (message: string) => void }} ctx
 * @returns {Inline[]}
 */
export function parseInline(src, ctx, inBold = false, inLink = false) {
  /** @type {Inline[]} */
  const out = [];
  let text = '';
  const flush = () => {
    out.push(text);
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    if (!inBold && src.startsWith('**', i)) {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'b', c: parseInline(src.slice(i + 2, end), ctx, true, inLink) });
        i = end + 2;
        continue;
      }
    }
    if (!inLink && src[i] === '[') {
      const link = linkAt(src, i);
      if (link) {
        flush();
        if (src[i - 1] === '!') ctx.warn('an image is not shown (its text stays)');
        const c = parseInline(link.label, ctx, inBold, true);
        const help = HELP_LINK.exec(link.href);
        if (help && ctx.pages.has(help[1])) out.push({ t: 'page', page: help[1], c });
        else if (!help && isScreenHref(link.href)) out.push({ t: 'route', href: link.href, c });
        else {
          ctx.warn(
            help
              ? `link to a help page that does not exist: ${link.href} (shown as text)`
              : `link is neither a help page nor a screen: ${link.href} (shown as text)`,
          );
          out.push(...c);
        }
        i = link.end;
        continue;
      }
    }
    text += src[i];
    i += 1;
  }
  flush();
  return merge(out);
}

const ORDERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;

/**
 * The page's body as blocks.
 *
 * @param {string} body
 * @param {{ pages: Set<string>, warn: (message: string) => void }} ctx
 * @param {number} firstLine the body's first line in the file, for warnings
 * @returns {Block[]}
 */
export function parseBlocks(body, ctx, firstLine = 1) {
  /** @type {Block[]} */
  const blocks = [];
  /** @type {{ line: number, text: string[] } | null} */
  let para = null;
  /** @type {{ t: 'ol' | 'ul', start: number, line: number, items: string[][] } | null} */
  let list = null;
  let lineNo = firstLine;
  const at = (line) => ({ ...ctx, warn: (m) => ctx.warn(`line ${line}: ${m}`) });
  const close = () => {
    if (para) blocks.push({ t: 'p', c: parseInline(para.text.join(' '), at(para.line)) });
    if (list) {
      const ctxAt = at(list.line);
      const items = list.items.map((item) => parseInline(item.join(' '), ctxAt));
      blocks.push(
        list.t === 'ol' && list.start !== 1
          ? { t: 'ol', start: list.start, items }
          : { t: list.t, items },
      );
    }
    para = null;
    list = null;
  };

  for (const raw of body.split('\n')) {
    const line = raw.trimEnd();
    const here = lineNo;
    lineNo += 1;
    if (line.trim() === '') {
      close();
      continue;
    }
    if (/<[A-Za-z!/]/.test(line)) ctx.warn(`line ${here}: HTML is shown as text`);
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading && (heading[1].length === 2 || heading[1].length === 3)) {
      close();
      const text = heading[2].replace(/\s+#+$/, '');
      blocks.push({ t: heading[1].length === 2 ? 'h2' : 'h3', c: parseInline(text, at(here)) });
      continue;
    }
    if (heading) ctx.warn(`line ${here}: only ## and ### headings are shown as headings`);
    else if (/^\s*(>|\||```|~~~|---\s*$|\*\*\*\s*$)/.test(line)) {
      ctx.warn(`line ${here}: quotes, tables, code and rules are shown as plain text`);
    }
    const ordered = heading ? null : ORDERED.exec(line);
    const bullet = heading || ordered ? null : BULLET.exec(line);
    if (ordered || bullet) {
      if (/^\s/.test(line)) ctx.warn(`line ${here}: a list inside a list is shown as one list`);
      const t = ordered ? 'ol' : 'ul';
      const text = ordered ? ordered[2] : bullet[1];
      if (!list || list.t !== t || para) {
        close();
        list = { t, start: ordered ? Number(ordered[1]) : 1, line: here, items: [] };
      }
      list.items.push([text]);
      continue;
    }
    // A line right under a list item continues it (Markdown's lazy continuation).
    if (list) list.items.at(-1).push(line.trim());
    else if (para) para.text.push(line.trim());
    else para = { line: here, text: [line.trim()] };
  }
  close();
  return blocks;
}

/**
 * One page: its front matter checked (errors throw), its body converted (warnings go to `warn`).
 *
 * @param {string} slug
 * @param {string} text
 * @param {{ pages: Set<string>, warn: (message: string) => void }} ctx
 * @returns {{ page: HelpPage, routes: string[] }}
 */
export function convertPage(slug, text, ctx) {
  if (!SLUG.test(slug)) throw new Error(`file name must be lower-case words and hyphens`);
  const { fields, body, bodyLine } = splitFrontMatter(text);
  const title = fields['title'];
  if (typeof title !== 'string' || title.trim() === '') throw new Error('"title" is missing');
  const routes = fields['routes'] ?? [];
  if (!Array.isArray(routes)) throw new Error('"routes" must be a list');
  for (const route of routes) {
    if (!ROUTE.test(route)) throw new Error(`route not understood: "${route}"`);
  }
  const day = (key) => {
    const value = fields[key];
    if (value === undefined) return null;
    if (!isDay(value)) throw new Error(`"${key}" must be a day written YYYY-MM-DD`);
    return value;
  };
  const updated = day('updated');
  const verified = day('verified');
  return {
    page: {
      slug,
      title: title.trim(),
      updated,
      verified,
      blocks: parseBlocks(body, ctx, bodyLine),
    },
    routes,
  };
}

/** Code-point order, the same on every machine (localeCompare is not). */
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** A route's shape: `/students/[id]` and `/students/[studentId]` are the same screen. */
const shape = (route) => route.replace(/\[[^\]]*\]/g, '[]');

const dynamic = (seg) => seg.startsWith('[') && seg.endsWith(']');

/** Could one address be both? Same length, and each segment equal or a `[param]` on either side. */
function overlap(a, b) {
  const x = a.split('/');
  const y = b.split('/');
  return (
    x.length === y.length && x.every((seg, i) => seg === y[i] || dynamic(seg) || dynamic(y[i]))
  );
}

/**
 * Every screen of the app: each `page.*` under `root` (`apps/web/src/app`) as its route, route
 * groups `(x)` left out of the path. Private (`_x`), parallel (`@x`) and intercepting (`(.)x`)
 * folders are skipped, and so are catch-all routes (`[...x]`), which no help page can name.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function appRoutesIn(root) {
  /** @type {string[]} */
  const out = [];
  const walk = (dir, segs) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name;
      if (entry.isDirectory()) {
        if (/^[_@]/.test(name) || /^\(\.+\)/.test(name)) continue;
        walk(path.join(dir, name), /^\(.+\)$/.test(name) ? segs : [...segs, name]);
      } else if (/^page\.(?:tsx|ts|jsx|js|mdx)$/.test(name)) {
        if (!segs.some((s) => s.startsWith('[...') || s.startsWith('[['))) {
          out.push(`/${segs.join('/')}`);
        }
      }
    }
  };
  walk(root, []);
  return [...new Set(out)].sort(order);
}

/**
 * Every page of a folder, and the route index: each page's routes → the page, and each other
 * screen a page's route would also match → null ("no page"; the app lets the fixed one win).
 * Errors (no front matter, a route claimed twice, a route that is no screen, the name `index`)
 * leave the page out; warnings never do. Without `screens` (small tests), routes are not checked
 * and no "no page" entries are made.
 *
 * @param {{ name: string, text: string }[]} files
 * @param {string[]} [screens] the app's routes (appRoutesIn)
 * @returns {{ pages: HelpPage[], index: HelpIndex, errors: string[], warnings: string[] }}
 */
export function buildHelp(files, screens) {
  const errors = [];
  const warnings = [];
  const known = screens ? new Set(screens) : null;
  const md = files.filter((f) => f.name.endsWith('.md'));
  const pages = new Set(md.map((f) => f.name.slice(0, -3)));
  /** @type {HelpPage[]} */
  const out = [];
  /** @type {Map<string, { route: string, slug: string }>} */
  const shapes = new Map();
  const bySlug = md
    .map((f) => ({ ...f, slug: f.name.slice(0, -3) }))
    .sort((a, b) => order(a.slug, b.slug));
  for (const { name, text, slug } of bySlug) {
    try {
      // index.json is the route index.
      if (slug === 'index') throw new Error('the name "index" is kept for the route index');
      const { page, routes } = convertPage(slug, text, {
        pages,
        warn: (m) => warnings.push(`${name}: ${m}`),
      });
      const own = new Set();
      for (const route of routes) {
        if (known && !known.has(route)) {
          const like = screens.find((s) => shape(s) === shape(route));
          throw new Error(
            `route ${route} is not a screen of the app${like ? ` (the screen is ${like})` : ''}`,
          );
        }
        const seen = shapes.get(shape(route));
        if (seen || own.has(shape(route))) {
          throw new Error(`route ${route} is already on ${seen?.slug ?? slug}.md`);
        }
        own.add(shape(route));
      }
      for (const route of routes) shapes.set(shape(route), { route, slug });
      out.push(page);
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  /** @type {Record<string, string | null>} */
  const routes = {};
  const claimed = [...shapes.values()];
  for (const { route, slug } of claimed) routes[route] = slug;
  for (const screen of screens ?? []) {
    if (!(screen in routes) && claimed.some(({ route }) => overlap(screen, route))) {
      routes[screen] = null;
    }
  }
  /** @type {Record<string, string | null>} */
  const sorted = {};
  for (const key of Object.keys(routes).sort(order)) sorted[key] = routes[key];
  return { pages: out, index: { routes: sorted }, errors, warnings };
}
