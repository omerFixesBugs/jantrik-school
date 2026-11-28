import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Sprint 1 P8, review focus 1: a template is data, so nothing a template holds may reach the page
 * as markup, CSS or an address. This scan keeps the documents code of the web app to that:
 * no dangerouslySetInnerHTML or other HTML sinks, no style given as a string, no href but a fixed
 * in-app path written in the code, and an image's src only from the renderer's object URLs. ESLint's react/no-danger is
 * on for the same folders.
 */

const SRC = path.resolve(import.meta.dirname, '../..');
const FOLDERS = ['components/documents', 'app/(app)/documents', 'lib/documents'];
const SELF = 'template-safety.test.ts';

export function templateSinks(code: string): string[] {
  const found: string[] = [];
  if (/dangerouslySetInnerHTML/.test(code)) found.push('dangerouslySetInnerHTML');
  if (
    /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|createContextualFragment/.test(
      code,
    )
  ) {
    found.push('an HTML sink');
  }
  if (/\beval\s*\(|new\s+Function\s*\(/.test(code)) found.push('eval');
  if (/\bstyle=\s*["'`]|\bstyle=\{\s*["'`]|cssText|setAttribute\(\s*["']style/.test(code)) {
    found.push('a style string');
  }
  // A fixed in-app link written in the code ("/documents/…") is fine; any other href is not.
  if (/\bhref=(?!"\/)|\bxlinkHref=|setAttribute\(\s*["']href/.test(code)) found.push('an href');
  for (const m of code.matchAll(/\bsrc=\{([^}]*)\}|\bsrc=["'`]/g)) {
    if (m[1]?.trim() !== 'url') found.push(`src=${m[0]}`);
  }
  return found;
}

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx?$/.test(e.name) && e.name !== SELF && !e.name.endsWith('.test.ts') ? [full] : [];
  });
}

describe('document templates reach the page as data only', () => {
  it('the documents code has no markup, style or address sink', () => {
    const files = FOLDERS.flatMap((f) => sources(path.join(SRC, f)));
    expect(files.length).toBeGreaterThan(5);
    const problems = files.flatMap((file) =>
      templateSinks(readFileSync(file, 'utf8')).map(
        (p) => `${path.relative(SRC, file).replaceAll('\\', '/')}: ${p}`,
      ),
    );
    expect(problems).toEqual([]);
  });

  it('the renderer takes an image only from an object URL it checked', () => {
    const renderer = readFileSync(path.join(SRC, 'components/documents/document-side.tsx'), 'utf8');
    expect(renderer).toMatch(/isObjectUrl\(url\) && \(/);
    expect(renderer.match(/\bsrc=/g)).toHaveLength(1);
  });

  it('the scan finds what it looks for', () => {
    const caught = [
      '<div dangerouslySetInnerHTML={{ __html: text }} />',
      'el.innerHTML = value;',
      "<div style={'color:' + c} />",
      '<div style="color:red" />',
      '<a href={layout.link}>x</a>',
      '<a href="javascript:alert(1)">x</a>',
      '<img src={element.src} />',
      '<img src="https://x" />',
      'box.style.cssText = css;',
      'new Function(code)()',
    ];
    for (const code of caught) expect(templateSinks(code), code).not.toEqual([]);
    const allowed = [
      '<img src={url} alt="" />',
      "<div style={{ left: mm(e.x), color: hex(e.color, '#000000') }} />",
      '<span>{resolveText(e.content, data, locale, kind)}</span>',
      '<Link href="/documents/id-cards">',
    ];
    for (const code of allowed) expect(templateSinks(code), code).toEqual([]);
  });
});
