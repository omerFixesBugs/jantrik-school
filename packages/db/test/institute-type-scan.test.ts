import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ThemePreset } from '../src/generated/prisma/client.js';
import { INSTITUTE_TYPES } from '../src/reference-data/templates.js';

// CLAUDE.md rule 2 (and the madrasa pack's global constraint): no business code branches on an
// institute type. Differences are template data, labels, scheme columns and module switches. This
// fails when an `institute_types.key` appears as a quoted string in the API or the web app.
// Keys that are also theme preset names (COACHING) are left out: themes are their own enum.

const ROOT = path.resolve(import.meta.dirname, '../../..');
const SOURCES = ['apps/api/src', 'apps/web/src'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : files(full);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [full] : [];
  });
}

describe('no institute-type checks in app code', () => {
  const themes = new Set<string>(Object.values(ThemePreset));
  const keys = INSTITUTE_TYPES.map((t) => t.key).filter((k) => !themes.has(k));

  it('knows the type keys it scans for', () => {
    expect(keys).toEqual(expect.arrayContaining(['NCTB_SCHOOL_BN', 'NCTB_SCHOOL_EN', 'QAWMI']));
  });

  it('finds none of them quoted in apps/api/src or apps/web/src', () => {
    const pattern = new RegExp(`['"\`](${keys.join('|')})['"\`]`);
    const hits: string[] = [];
    for (const dir of SOURCES) {
      for (const file of files(path.join(ROOT, dir))) {
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (pattern.test(line)) hits.push(`${path.relative(ROOT, file)}:${i + 1}`);
          });
      }
    }
    expect(hits).toEqual([]);
  });
});
