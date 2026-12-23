#!/usr/bin/env node
/**
 * Writes the help pages for the app (docs/help/README.md → In the app): each `docs/help/bn/*.md`
 * as `public/help/bn/<page>.json`, and `public/help/bn/index.json`, the route index the top bar's
 * "?" reads: each screen a page names → that page, and each other screen a page's route would
 * also match → null. The screens are the `page.tsx` files under `src/app`. The output is
 * git-ignored.
 *
 * Before `next build` (prebuild) a page that cannot be read (no front matter or title, a bad date,
 * a route on two pages or on no screen) stops the build. Before `next dev` (predev, `--dev`) it
 * is reported and left out, and the other pages are written. A warning (a link shown as text)
 * never stops it; the unit test over the real pages fails on one. Without docs/help/bn the index
 * is empty and no screen shows the button. The production image's build has it: .dockerignore
 * lets docs/help in.
 *
 * The new output is written beside the old one and then put in its place.
 *
 *   node scripts/build-help.mjs [--dev]
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { appRoutesIn, buildHelp } from './help-markdown.mjs';

const dev = process.argv.includes('--dev');
const WEB = path.resolve(import.meta.dirname, '..');
const SOURCE = path.resolve(WEB, '../../docs/help/bn');
const SCREENS = path.join(WEB, 'src/app');
const OUT = path.join(WEB, 'public/help/bn');
const NEXT = `${OUT}.new-${process.pid}`;
const OLD = `${OUT}.old-${process.pid}`;

/** Writes the files into a new folder, then swaps it in for the old one. */
function publish(files) {
  rmSync(NEXT, { recursive: true, force: true });
  mkdirSync(NEXT, { recursive: true });
  for (const [name, body] of files) writeFileSync(path.join(NEXT, name), JSON.stringify(body));
  const had = existsSync(OUT);
  if (had) {
    try {
      renameSync(OUT, OLD);
    } catch (error) {
      // EXDEV: an overlay file system (a Docker build step) cannot rename a folder an earlier
      // layer made. Remove it instead; only a running dev server could see the gap.
      if (error.code !== 'EXDEV') throw error;
      rmSync(OUT, { recursive: true, force: true });
    }
  }
  renameSync(NEXT, OUT);
  if (had) rmSync(OLD, { recursive: true, force: true });
}

if (!existsSync(SOURCE)) {
  console.warn('help: docs/help/bn is not here: no help pages in this build.');
  publish([['index.json', { routes: {} }]]);
  process.exit(0);
}

const files = readdirSync(SOURCE)
  .filter((name) => name.endsWith('.md'))
  .map((name) => ({ name, text: readFileSync(path.join(SOURCE, name), 'utf8') }));
const { pages, index, errors, warnings } = buildHelp(files, appRoutesIn(SCREENS));
for (const warning of warnings) console.warn(`help: ${warning}`);
if (errors.length > 0) {
  const list = errors.join('\n  ');
  if (!dev) {
    console.error(`help: these pages cannot be read:\n  ${list}`);
    process.exit(1);
  }
  console.error(`help: left out until fixed (next build stops on them):\n  ${list}`);
}
publish([...pages.map((page) => [`${page.slug}.json`, page]), ['index.json', index]]);
const shown = Object.values(index.routes).filter((slug) => slug !== null).length;
console.log(`help: ${pages.length} pages, ${shown} screens → public/help/bn`);
