import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Plan C, threat 6 (docs/plans/plan-c-same-origin.md → Security): the API now answers on the web
// app's own origin (`/api`), so an answer a browser rendered as a page would run as the app. JSON
// cannot (helmet's nosniff and CSP are on every answer: content-safety.e2e-spec.ts), and every file
// the API sends is a download (Content-Disposition: attachment), except the few below. This scan
// fails when a new file route forgets; reviewers still check new file routes.

const SRC = path.resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
  });
}

const files = sources(SRC).map((full) => ({
  file: path.relative(SRC, full).split(path.sep).join('/'),
  text: readFileSync(full, 'utf8'),
}));

/** Every way the code sets an answer's Content-Type. */
const SETS_TYPE =
  /\.setHeader\(\s*['"]Content-Type['"]|\bres\.type\(|\.contentType\(|@Header\(\s*['"]Content-Type['"]|^\s*['"]Content-Type['"]\s*:|\bres\.set\(\s*['"]Content-Type['"]/gim;
const ATTACHMENT = /['"`]Content-Disposition['"`]\s*,\s*['"`]attachment;/i;

/**
 * The answers that are not downloads, each for a reason. A stale entry fails the scan, so the
 * list stays exact.
 */
const NOT_DOWNLOADS: { file: string; code: string; why: string }[] = [
  {
    file: 'files/files.module.ts',
    code: 'res.type(file.mime)',
    why: 'stored images (StoredMime: JPEG, PNG or WebP, re-encoded on upload), behind a token',
  },
  {
    file: 'platform/platform-support.ts',
    code: 'res.type(shot.mime)',
    why: "a support ticket's screenshot (re-encoded PNG or JPEG) for Jantrik, behind its session",
  },
  {
    file: 'admission/admission.module.ts',
    code: 'res.type(photo.mime)',
    why: "an applicant's photo (re-encoded JPEG), behind a token",
  },
  {
    file: 'documents/documents.module.ts',
    code: ".setHeader('Content-Type', answer.contentType)",
    why: 'multipart/form-data of photos for fetch() (POST, behind a token): no browser renders it',
  },
  {
    file: 'payments/public/gateway-signals.controller.ts',
    code: "@Header('Content-Type', 'text/plain; charset=utf-8')",
    why: 'the gateway\'s "OK": plain text, never HTML',
  },
  {
    file: 'ingest/ingest.controller.ts',
    code: "'Content-Type': 'text/plain; charset=utf-8'",
    why: "the device receiver's plain-text answers, on its own port, never under /api",
  },
];

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

/** The few lines around `index`: a type and its disposition are set together. */
function around(text: string, index: number, lines = 6): string {
  const all = text.split('\n');
  const at = lineOf(text, index) - 1;
  return all.slice(Math.max(0, at - lines), at + lines + 1).join('\n');
}

describe('file answers on the app origin (plan C, threat 6)', () => {
  const sets = files.flatMap(({ file, text }) =>
    [...text.matchAll(SETS_TYPE)].map((m) => ({
      file,
      index: m.index,
      line: lineOf(text, m.index),
      code: text.slice(m.index, text.indexOf('\n', m.index)).trim(),
      window: around(text, m.index),
    })),
  );

  it('finds the places that set a type (the scan itself works)', () => {
    // The CSV downloads, the template, the export ZIP and the exceptions at least.
    expect(sets.length).toBeGreaterThanOrEqual(15);
    expect(sets.map((s) => s.file)).toContain('exports/exports.module.ts');
    expect(sets.map((s) => s.file)).toContain('imports/imports.module.ts');
  });

  it('sends every file as an attachment, except the listed images and plain texts', () => {
    const missing = sets
      .filter((s) => !NOT_DOWNLOADS.some((n) => n.file === s.file && s.code.includes(n.code)))
      .filter((s) => !ATTACHMENT.test(s.window))
      .map((s) => `${s.file}:${s.line} ${s.code}`);
    expect(missing).toEqual([]);
  });

  it('keeps the list of exceptions exact (no stale entry)', () => {
    for (const n of NOT_DOWNLOADS) {
      expect(
        sets.some((s) => s.file === n.file && s.code.includes(n.code)),
        `${n.file}: ${n.code}`,
      ).toBe(true);
    }
  });

  it('serves stored images only as JPEG, PNG or WebP (never SVG or HTML)', () => {
    const shared = readFileSync(path.resolve(SRC, '../../../packages/shared/src/files.ts'), 'utf8');
    expect(shared).toMatch(
      /export type StoredMime = 'image\/jpeg' \| 'image\/png' \| 'image\/webp';/,
    );
  });

  it('gives every route that answers a string or bytes itself an explicit type', () => {
    // Express answers a bare string as text/html: on the app origin that would be a page.
    const helpers = files.flatMap(({ text }) =>
      [...text.matchAll(/function (\w+)\(([^)]*)\)[^]*?\n\}/g)]
        .filter((m) => /\bres: Response\b/.test(m[2]!) && /Content-Type|\bres\.type\(/.test(m[0]))
        .map((m) => m[1]!),
    );
    expect(helpers).toContain('sendCsv');
    expect(helpers).toContain('sendStoredImage');
    const untyped: string[] = [];
    for (const { file, text } of files) {
      if (!text.includes('@Controller(')) continue;
      const starts = [...text.matchAll(/@(Get|Post|Put|Patch|Delete)\(/g)].map((m) => m.index);
      starts.forEach((start, i) => {
        const chunk = text.slice(start, starts[i + 1] ?? text.length);
        const signature = /\)\s*:\s*([^{;]+?)\s*\{/.exec(chunk);
        const returnsString = signature !== null && /\bstring\b/.test(signature[1]!);
        const sendsItself = /\bres\.(send|end|write)\(/.test(chunk);
        if (!returnsString && !sendsItself) return;
        const typed =
          /Content-Type|\bres\.type\(/.test(chunk) ||
          helpers.some((name) => new RegExp(`\\b${name}\\(`).test(chunk)) ||
          // A bodiless answer (304, 204) has no type to set.
          (!returnsString && !/\bres\.(send|write)\(/.test(chunk));
        if (!typed) untyped.push(`${file}:${lineOf(text, start)}`);
      });
    }
    expect(untyped).toEqual([]);
  });
});
