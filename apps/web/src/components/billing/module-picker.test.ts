import { LOCKABLE_MODULES } from '@jantrik/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ModulePicker } from './module-picker';
import { PackageBands } from './package-bands';

// The module picker and a package's bands, shared by /billing and the sign-up form (/start,
// self-serve step 6b), rendered as the server would, with each page's own words.

const picker = (over: Partial<Parameters<typeof ModulePicker>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(ModulePicker, {
      testIdPrefix: 'start',
      coreName: 'Core',
      alwaysOn: 'Always on',
      name: (m) => `name:${m}`,
      lines: (m) => [`about:${m}`, `price:${m}`],
      isOn: (m) => m === 'FEES',
      onTick: () => undefined,
      ...over,
    }),
  );

/** Each line's test id, whether its box is ticked and fixed, and its text. */
function rows(html: string) {
  return [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, li]) => ({
    id: /data-testid="([^"]+)"/.exec(li!)?.[1] ?? null,
    checked: /<input[^>]*\schecked=""/.test(li!),
    disabled: /<input[^>]*\sdisabled=""/.test(li!),
    text: li!.replace(/<[^>]*>/g, '|').replace(/\|+/g, '|'),
  }));
}

describe('the module picker', () => {
  it('CORE first, ticked and fixed, then every module in order, each with its lines', () => {
    const html = picker();
    expect(html).toContain('data-testid="start-modules"');
    const list = rows(html);
    expect(list).toHaveLength(1 + LOCKABLE_MODULES.length);
    expect(list[0]).toMatchObject({ id: null, checked: true, disabled: true });
    expect(list[0]!.text).toBe('|Core|about:CORE|price:CORE|Always on|');
    expect(list.slice(1).map((r) => r.id)).toEqual(
      LOCKABLE_MODULES.map((m) => `start-module-${m}`),
    );
    const fees = list.find((r) => r.id === 'start-module-FEES')!;
    expect(fees).toMatchObject({ checked: true, disabled: false });
    expect(fees.text).toBe('|name:FEES|about:FEES|price:FEES|');
    expect(list.find((r) => r.id === 'start-module-EXAMS')).toMatchObject({
      checked: false,
      disabled: false,
    });
  });

  it('a fixed module (a package’s own) is ticked and cannot be changed; no line, none shown', () => {
    const list = rows(
      picker({ testIdPrefix: 'billing', isFixed: (m) => m === 'HIFZ', lines: () => [] }),
    );
    expect(list.find((r) => r.id === 'billing-module-HIFZ')).toMatchObject({
      checked: true,
      disabled: true,
      text: '|name:HIFZ|',
    });
  });
});

describe('a package’s bands', () => {
  it('up to, between, from: each band’s words with its counts and price', () => {
    const html = renderToStaticMarkup(
      createElement(PackageBands, {
        bands: [
          { upToStudents: 100, pricePaisa: 100_000 },
          { upToStudents: 300, pricePaisa: 250_000 },
          { upToStudents: null, pricePaisa: 400_000 },
        ],
        locale: 'en',
        text: (key, v) => `${key}(${v.from},${v.to},${v.price})`,
      }),
    );
    expect(html.replace(/<[^>]*>/g, '|').replace(/\|+/g, '|')).toBe(
      '|bandUpTo(,100,৳1,000)|bandRange(101,300,৳2,500)|bandFrom(301,,৳4,000)|',
    );
  });
});
