#!/usr/bin/env node
/**
 * Writes the help pages for the app (docs/help/README.md → In the app): each `docs/help/bn/*.md`
 * as `public/help/bn/<page>.json`, and `public/help/bn/index.json` (route pattern → page), which
 * the top bar's "?" button reads to know whether a screen has a page. Runs before `next dev` and
 * `next build` (predev, prebuild); the output is git-ignored.
 *
 * A page that cannot be read (no front matter, no title, a bad date, a route claimed twice) stops
 * the build; a warning (a link that is shown as text) does not, but the unit test over the real
 * pages fails on it. Without docs/help/bn (the production image's build leaves docs/ out), the
 * index is empty and no screen shows the button.
 *
 *   node scripts/build-help.mjs
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildHelp } from './help-markdown.mjs';

const WEB = path.resolve(import.meta.dirname, '..');
const SOURCE = path.resolve(WEB, '../../docs/help/bn');
const OUT = path.join(WEB, 'public/help/bn');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

if (!existsSync(SOURCE)) {
  console.warn('help: docs/help/bn is not here: no help pages in this build.');
  writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ routes: {} }));
  process.exit(0);
}

const files = readdirSync(SOURCE)
  .filter((name) => name.endsWith('.md'))
  .map((name) => ({ name, text: readFileSync(path.join(SOURCE, name), 'utf8') }));
const { pages, index, errors, warnings } = buildHelp(files);
for (const warning of warnings) console.warn(`help: ${warning}`);
if (errors.length > 0) {
  console.error(`help: these pages cannot be read:\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
for (const page of pages) {
  writeFileSync(path.join(OUT, `${page.slug}.json`), JSON.stringify(page));
}
writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index));
console.log(
  `help: ${pages.length} pages, ${Object.keys(index.routes).length} screens → public/help/bn`,
);
