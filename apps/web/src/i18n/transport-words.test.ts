import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Review round 1 of transport (phase 2 item 5): S3, the picker's hints name the class in the
// institute's own word (`useLabel`), never a fixed "শ্রেণি" / "class"; N3, the call button next to
// a student on the roster names the guardian it calls, not the student.

const root = path.resolve(import.meta.dirname, '../..');
const transport = (locale: string) =>
  JSON.parse(
    readFileSync(path.join(root, `messages/transport/transport.${locale}.json`), 'utf8'),
  ) as Record<string, Record<string, string>>;

describe.each([
  ['bn', /শ্রেণি/, /অভিভাবক/],
  ['en', /\bclass\b/i, /guardian/i],
])('%s: transport words', (locale, classWord, guardianWord) => {
  it.each(['whoHint', 'pickFirst'])('assign.%s uses the institute’s class word', (key) => {
    const text = transport(locale)['assign']![key]!;
    expect(text).toContain('{classLevel}');
    expect(text.replace('{classLevel}', '')).not.toMatch(classWord);
  });

  it('the roster’s call button names the guardian', () => {
    const text = transport(locale)['route']!['callGuardian'];
    expect(text).toContain('{name}');
    expect(text).toMatch(guardianWord);
  });
});

describe('the screens pass the words', () => {
  const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

  it('the assign page fills {classLevel} from the institute’s labels', () => {
    const source = read('src/app/(app)/transport/routes/[id]/assign/page.tsx');
    expect(source).toMatch(/t\('whoHint', \{\s*classLevel: label\('class_level'/);
    expect(source).toMatch(/t\('pickFirst', \{\s*classLevel: label\('class_level'/);
  });

  it('the roster calls the guardian by that label', () => {
    expect(read('src/app/(app)/transport/routes/[id]/page.tsx')).toMatch(/t\('callGuardian'/);
  });
});
