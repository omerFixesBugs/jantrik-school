import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Sprint 1 P8, review focus 1: a template is data, so nothing a template holds may reach the page
 * as markup, CSS or an address. This scan keeps the documents code of the web app to that:
 * no dangerouslySetInnerHTML or other HTML sinks, no style given as a string, no href but a fixed
 * in-app path written in the code, and an image's src only from the renderer's object URLs. ESLint's react/no-danger is
 * on for the same folders.
 *
 * DR-A: a link may carry ids, only as a template literal that starts with a fixed path segment
 * ("/children/…", never "/${…}" or "//host") and puts every value through `idPart()` from
 * lib/documents/ids.ts, which lets nothing but a UUID through.
 */

const SRC = path.resolve(import.meta.dirname, '../..');
const FOLDERS = ['components/documents', 'app/(app)/documents', 'lib/documents'];
const SELF = 'template-safety.test.ts';

/** `${idPart(x)}` or `${idPart(a.b)}`: an id, checked at run time. */
const ID_PART = String.raw`\$\{idPart\([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\)\}`;
/**
 * The hrefs allowed: a fixed in-app path in quotes, or a template literal with a fixed first path
 * segment whose only values are `idPart()`. Neither may start with "//" or "/\\" (another host).
 */
const SAFE_HREF = new RegExp(
  String.raw`^href=(?:"\/(?![\/\\])[^"]*"|\{\`\/[a-z](?:[\w\-\/.?=&]|${ID_PART})*\`\})`,
);

function unsafeHref(code: string): boolean {
  for (const m of code.matchAll(/\bhref=/g)) {
    if (!SAFE_HREF.test(code.slice(m.index))) return true;
  }
  return false;
}

export function templateSinks(code: string, file = ''): string[] {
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
  // A fixed in-app link written in the code ("/documents/…"), or one whose only values are
  // idPart(), is fine; any other href is not.
  if (unsafeHref(code) || /\bxlinkHref=|setAttribute\(\s*["']href/.test(code)) {
    found.push('an href');
  }
  // idPart() only counts when it is the real one.
  if (
    file !== 'lib/documents/ids.ts' &&
    /\bidPart\(/.test(code) &&
    !/import \{ idPart \} from '@\/lib\/documents\/ids';/.test(code)
  ) {
    found.push('an idPart not imported from lib/documents/ids');
  }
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
    const problems = files.flatMap((file) => {
      const rel = path.relative(SRC, file).replaceAll('\\', '/');
      return templateSinks(readFileSync(file, 'utf8'), rel).map((p) => `${rel}: ${p}`);
    });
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
      // DR-A: ids only through idPart, after a fixed first segment, on this host.
      '<a href="//evil.example/x">x</a>',
      '<a href="/\\evil.example/x">x</a>',
      '<Link href={`/children/${childId}/documents`}>',
      '<Link href={`/${idPart(x)}/documents`}>',
      '<Link href={`//evil.example/${idPart(x)}`}>',
      '<Link href={`/children/${idPart(a + b)}`}>',
      '<Link href={`/children/${idPart(x)}${y}`}>',
      '<Link href={`/children/${idPart(x)}/` + y}>',
      '<Link href={`/children/${idPart(x())}`}>',
      '<Link href={`javascript:${idPart(x)}`}>',
      '<Link href={issueHref}>',
      // idPart must be the real one.
      'const idPart = (v: string) => v;\n<Link href={`/children/${idPart(x)}`}>',
    ];
    for (const code of caught) expect(templateSinks(code), code).not.toEqual([]);
    const allowed = [
      '<img src={url} alt="" />',
      "<div style={{ left: mm(e.x), color: hex(e.color, '#000000') }} />",
      '<span>{resolveText(e.content, data, locale, kind)}</span>',
      '<Link href="/documents/id-cards">',
      "import { idPart } from '@/lib/documents/ids';\n<Link href={`/children/${idPart(childId)}/documents`}>",
      "import { idPart } from '@/lib/documents/ids';\n<Link href={`/documents/testimonials/new?studentId=${idPart(s.id)}&requestId=${idPart(r.id)}`}>",
    ];
    for (const code of allowed) expect(templateSinks(code), code).toEqual([]);
  });
});
