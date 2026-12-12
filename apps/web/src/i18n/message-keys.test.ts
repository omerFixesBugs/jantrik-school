import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { HELD_REASONS, SKIPPED_REASONS } from '@jantrik/shared';
import { createTranslator } from 'next-intl';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadMessages } from './load-messages';

/*
 * Review round 1 of #78: the books' message files were wrapped in their own namespace's name, so
 * every key sat one level too deep (`accounts.accounts.voucher.title`) and each accounts screen
 * showed message ids instead of its texts. This test reads every `t('…')` with a literal key
 * whose translator names its namespace literally (`useTranslations('…')`,
 * `getTranslations('…')`) and checks the key is a text in both languages, as the server loads
 * them. Keys built at run time (`t(\`types.${x}\`)`) are not checked here.
 */

const SRC = path.resolve(import.meta.dirname, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Each literal key used, with its namespace: a call goes with its name's nearest binding above it. */
function usedKeys(file: string): { ns: string; key: string }[] {
  const src = readFileSync(file, 'utf8');
  const bindings = [
    ...src.matchAll(
      /(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\(\s*'([^']+)'\s*\)/g,
    ),
  ].map((m) => ({ name: m[1]!, ns: m[2]!, at: m.index }));
  const out: { ns: string; key: string }[] = [];
  for (const name of new Set(bindings.map((b) => b.name))) {
    const call = new RegExp(`(?<![\\w.])${name}(?:\\.rich|\\.markup)?\\(\\s*'([^']+)'`, 'g');
    for (const m of src.matchAll(call)) {
      const binding = bindings.filter((b) => b.name === name && b.at < m.index).at(-1);
      if (binding) out.push({ ns: binding.ns, key: m[1]! });
    }
  }
  return out;
}

const at = (messages: Record<string, unknown>, dotted: string): unknown =>
  dotted
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages);

const messages: Record<string, Record<string, unknown>> = {};
beforeAll(async () => {
  messages['bn'] = await loadMessages('bn');
  messages['en'] = await loadMessages('en');
});

describe('every literal message key the screens use is a text', () => {
  it.each(['bn', 'en'])('%s', (locale) => {
    const missing: string[] = [];
    for (const file of sourceFiles(SRC)) {
      for (const { ns, key } of usedKeys(file)) {
        if (typeof at(messages[locale]!, `${ns}.${key}`) !== 'string') {
          missing.push(`${path.relative(SRC, file)}: ${ns}.${key}`);
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it('the books (build program item 3) find their texts where their screens ask for them', () => {
    for (const locale of ['bn', 'en']) {
      expect(typeof at(messages[locale]!, 'accounts.voucher.narration'), locale).toBe('string');
      expect(typeof at(messages[locale]!, 'accounts.tabs.label'), locale).toBe('string');
      expect(at(messages[locale]!, 'accounts.accounts'), locale).toBeUndefined();
    }
  });

  it('the posting banner names every held reason, and a waiting count past its bound (review round 2 of #80)', () => {
    for (const locale of ['bn', 'en']) {
      for (const reason of HELD_REASONS) {
        const text = at(messages[locale]!, `accounts.posting.reasons.${reason}`);
        expect(typeof text, `${locale}: ${reason}`).toBe('string');
      }
      expect(typeof at(messages[locale]!, 'accounts.posting.waitingMore'), locale).toBe('string');
    }
    expect(HELD_REASONS).toContain('BOOK_LOW');
    expect(HELD_REASONS).toContain('RESTRICTED');
    expect(HELD_REASONS).not.toContain('CASH_LOW');
    expect(SKIPPED_REASONS).toEqual(['VOIDED', 'BEFORE_START']);
  });

  it('payroll’s part of the opening balances counts in Bangla digits: a plural’s #, never a bare {count} (review round 2 of #84)', () => {
    const t = createTranslator({
      locale: 'bn',
      messages: messages['bn'] as never,
      namespace: 'accounts.opening' as never,
    }) as unknown as (key: string, values: Record<string, unknown>) => string;
    const values = { fund: 'সাধারণ তহবিল', amount: '৳২,০০০', count: 3 };
    expect(t('payrollAdvancesFund', values)).toBe('সাধারণ তহবিল: ৳২,০০০ (৩টি অগ্রিম)');
    expect(t('payrollPayableFund', values)).toBe('সাধারণ তহবিল: ৳২,০০০ (৩টি বেতন স্লিপ)');
  });
});
