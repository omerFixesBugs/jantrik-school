import { describe, expect, it } from 'vitest';
import {
  jsonbTextBytes,
  layoutSchema,
  parseLayout,
  type DocumentKind,
  type Layout,
  type LayoutElement,
} from '../index.js';

// Sprint 1 P8, review focus 1: a template is data. Every shape outside the whitelist is refused
// with its path; text that passes is a plain string.

const text = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'name',
  type: 'text',
  x: 300,
  y: 200,
  w: 500,
  h: 60,
  rotate: 0,
  opacity: 100,
  layer: 'normal',
  content: [{ f: 'student.name_bn' }],
  font: 'body',
  size: 100,
  weight: 600,
  color: '#1a1a1a',
  align: 'start',
  valign: 'middle',
  lineHeight: 120,
  fit: 'shrink',
  ...over,
});

/** A landscape CR80 ID card front (85.6 × 54 mm). */
const idFront = (): Layout =>
  ({
    v: 1,
    background: '#ffffff',
    bands: null,
    elements: [
      {
        id: 'bg',
        type: 'rect',
        x: 0,
        y: 0,
        w: 856,
        h: 120,
        rotate: 0,
        opacity: 100,
        layer: 'normal',
        fill: '#0f766e',
        stroke: null,
        strokeWidth: 0,
        radius: 0,
      },
      {
        id: 'logo',
        type: 'image',
        x: 30,
        y: 15,
        w: 90,
        h: 90,
        rotate: 0,
        opacity: 100,
        layer: 'normal',
        source: 'institute.logo',
        fit: 'contain',
        border: null,
        radius: 0,
      },
      {
        id: 'photo',
        type: 'image',
        x: 40,
        y: 150,
        w: 220,
        h: 280,
        rotate: 0,
        opacity: 100,
        layer: 'normal',
        source: 'student.photo',
        fit: 'cover',
        border: { color: '#0f766e', width: 5 },
        radius: 10,
      },
      text(),
      text({
        id: 'roll',
        y: 270,
        content: [{ f: 'label.roll' }, { s: ': ' }, { f: 'enrolment.roll' }],
        weight: 400,
      }),
      {
        id: 'qr',
        type: 'qr',
        x: 680,
        y: 360,
        w: 160,
        h: 160,
        rotate: 0,
        opacity: 100,
        layer: 'normal',
        showCode: false,
      },
      {
        id: 'rule',
        type: 'line',
        x: 300,
        y: 340,
        w: 360,
        h: 2,
        rotate: 0,
        opacity: 100,
        layer: 'normal',
        stroke: '#999999',
        strokeWidth: 2,
        dash: 'solid',
      },
    ] as unknown as LayoutElement[],
  }) as Layout;

const withElement = (e: Record<string, unknown>): unknown => ({
  ...idFront(),
  elements: [...idFront().elements, e],
});

const parse = (input: unknown, kind: DocumentKind = 'ID_CARD') =>
  parseLayout(kind, 'CR80', 'LANDSCAPE', input);

/** The issues of a refused layout (fails the test if it was accepted). */
function issues(input: unknown, kind: DocumentKind = 'ID_CARD') {
  const result = parse(input, kind);
  if (result.ok) throw new Error('expected the layout to be refused');
  return result.issues;
}

const last = idFront().elements.length; // the index withElement adds at

describe('layoutSchema', () => {
  it('accepts a valid ID card front', () => {
    const result = parse(idFront());
    expect(result).toEqual({ ok: true, value: idFront() });
  });

  describe('fields', () => {
    it.each([
      ['student.password', 'unknown_field'],
      ['student.password_hash', 'unknown_field'],
      ['tc.left_on', 'unknown_field'],
      ['__proto__', 'invalid_format'],
      ['constructor', 'invalid_format'],
    ])('refuses %s on an ID card', (f, code) => {
      expect(issues(withElement(text({ id: 'bad', content: [{ f }] })))).toContainEqual({
        path: `elements.${last}.content.0.f`,
        code,
      });
    });

    it('refuses a leaving paper field on an ID card (P8-M), allows it on a TC', () => {
      const birth = text({ id: 'brn', content: [{ f: 'student.birth_registration_no' }] });
      expect(issues(withElement(birth))).toContainEqual({
        path: `elements.${last}.content.0.f`,
        code: 'unknown_field',
      });
      const tc = { v: 1, background: null, bands: null, elements: [birth] };
      expect(parseLayout('TC', 'A4', 'PORTRAIT', tc).ok).toBe(true);
    });
  });

  describe('the page', () => {
    it('refuses an element one unit past the CR80 width', () => {
      expect(issues(withElement(text({ id: 'wide', x: 357, w: 500 })))).toContainEqual({
        path: `elements.${last}`,
        code: 'off_page',
      });
      expect(parse(withElement(text({ id: 'edge', x: 356, w: 500 }))).ok).toBe(true);
    });

    it('refuses a 90° turned box that leaves the page, accepts it upright', () => {
      // 500 × 60 turned about its centre covers 60 × 500 from y = 200 + 30 − 250 = −20.
      const turned = text({ id: 'turned', x: 300, y: 200, w: 500, h: 60, rotate: 90 });
      expect(issues(withElement(turned))).toContainEqual({
        path: `elements.${last}`,
        code: 'off_page',
      });
      expect(parse(withElement({ ...turned, rotate: 0 })).ok).toBe(true);
      expect(parse(withElement({ ...turned, rotate: 180 })).ok).toBe(true);
      expect(parse(withElement({ ...turned, y: 230, rotate: 270 })).ok).toBe(true);
    });

    it('refuses an element under 1 mm, except a line', () => {
      expect(issues(withElement(text({ id: 'tiny', h: 9 })))).toContainEqual({
        path: `elements.${last}`,
        code: 'too_small',
      });
    });

    it('keeps 5 mm from the edges of an A4 or A5 page; a CR80 card goes to its edge', () => {
      const near = text({ id: 'near', x: 40, y: 100 });
      const a5 = { v: 1, background: null, bands: null, elements: [near] };
      const refused = parseLayout('ID_CARD', 'A5', 'LANDSCAPE', a5);
      expect(refused.ok ? [] : refused.issues).toContainEqual({
        path: 'elements.0',
        code: 'outside_safe_area',
      });
      expect(
        parseLayout('ID_CARD', 'A5', 'LANDSCAPE', { ...a5, elements: [{ ...near, x: 50 }] }).ok,
      ).toBe(true);
      // A background rectangle to the card's edges.
      expect(parse(idFront()).ok).toBe(true);
    });
  });

  describe('size', () => {
    it('refuses 81 elements', () => {
      const elements = Array.from({ length: 81 }, (_, i) => text({ id: `t${i}` }));
      expect(issues({ ...idFront(), elements })).toContainEqual({
        path: 'elements',
        code: 'too_big',
      });
    });

    it('refuses a static text of 501 characters, accepts 500', () => {
      expect(
        issues(withElement(text({ id: 'long', content: [{ s: 'x'.repeat(501) }] }))),
      ).toContainEqual({ path: `elements.${last}.content.0.s`, code: 'too_big' });
      const split = [{ s: 'x'.repeat(300) }, { f: 'student.code' }, { s: 'y'.repeat(201) }];
      expect(issues(withElement(text({ id: 'long', content: split })))).toContainEqual({
        path: `elements.${last}.content`,
        code: 'text_too_long',
      });
      expect(parse(withElement(text({ id: 'ok', content: [{ s: 'x'.repeat(500) }] }))).ok).toBe(
        true,
      );
    });

    it('refuses a side over 64 KB as the database stores it', () => {
      // 80 texts of 300 Bangla letters: 3 bytes each in UTF-8, about 72 KB.
      const elements = Array.from({ length: 80 }, (_, i) =>
        text({ id: `t${i}`, content: [{ s: 'ক'.repeat(300) }] }),
      );
      const side = { ...idFront(), elements };
      expect(jsonbTextBytes(side)).toBeGreaterThan(65_536);
      expect(issues(side)).toContainEqual({ path: '', code: 'too_large' });
    });

    it('measures like PostgreSQL prints a jsonb', () => {
      // SELECT octet_length('{"a":1,"b":[1,2],"c":"ক"}'::jsonb::text) = 33
      expect(jsonbTextBytes({ a: 1, b: [1, 2], c: 'ক' })).toBe(33);
    });
  });

  describe('injection shapes', () => {
    it.each<[string, Record<string, unknown>, string, string]>([
      ['a colour with CSS', { color: 'red;background:url(x)' }, 'color', 'invalid_format'],
      ['a three-digit colour', { color: '#fff' }, 'color', 'invalid_format'],
      ['a font with CSS', { font: 'x}body{' }, 'font', 'invalid_value'],
      ['weight 650', { weight: 650 }, 'weight', 'invalid_value'],
      ['a style key', { style: 'color:red' }, '', 'unrecognized_keys'],
      ['an html key', { html: '<b>x</b>' }, '', 'unrecognized_keys'],
      ['a fractional position', { x: 10.5 }, 'x', 'invalid_type'],
    ])('refuses %s on a text', (_name, over, key, code) => {
      expect(issues(withElement(text({ id: 'bad', ...over })))).toContainEqual({
        path: `elements.${last}${key ? `.${key}` : ''}`,
        code,
      });
    });

    it('refuses an element of type html', () => {
      expect(issues(withElement({ ...text({ id: 'bad' }), type: 'html' }))).toContainEqual({
        path: `elements.${last}.type`,
        code: 'invalid_union',
      });
    });

    it('refuses a QR with a url and an image with a src', () => {
      const qr = idFront().elements.find((e) => e.type === 'qr')!;
      const others = idFront().elements.filter((e) => e.type !== 'qr');
      expect(
        issues({ ...idFront(), elements: [...others, { ...qr, url: 'https://evil.example' }] }),
      ).toContainEqual({ path: `elements.${others.length}`, code: 'unrecognized_keys' });
      const photo = idFront().elements.find((e) => e.id === 'photo')!;
      expect(
        issues(withElement({ ...photo, id: 'img', src: 'https://evil.example/x.png' })),
      ).toContainEqual({ path: `elements.${last}`, code: 'unrecognized_keys' });
      expect(
        issues(withElement({ ...photo, id: 'img', source: { url: 'https://x' } })),
      ).toContainEqual({ path: `elements.${last}.source`, code: 'invalid_union' });
    });

    it('refuses an unknown key on the side itself', () => {
      expect(issues({ ...idFront(), script: 'alert(1)' })).toContainEqual({
        path: '',
        code: 'unrecognized_keys',
      });
    });

    // Review round 1 of #41: PostgreSQL cannot store a NUL in jsonb nor a lone surrogate (a 500),
    // and controls or bidi overrides would only hide or reorder what prints.
    it.each([
      ['a NUL', 'a\u0000b'],
      ['a bell', 'a\u0007b'],
      ['a carriage return', 'a\rb'],
      ['DEL', 'a\u007fb'],
      ['a lone high surrogate', 'a\ud800b'],
      ['a lone low surrogate', 'a\udc00b'],
      ['a right-to-left override', 'a\u202eb'],
      ['a left-to-right embedding', 'a\u202ab'],
      ['a first-strong isolate', 'a\u2068b'],
      ['a pop directional isolate', 'a\u2069b'],
      // Review round 2 of #41: the C1 controls too.
      ['a next line (C1)', 'a\u0085b'],
      ['a C1 control', 'a\u0080b'],
      ['the last C1 control', 'a\u009fb'],
    ])('refuses %s in static text', (_name, s) => {
      expect(issues(withElement(text({ id: 'ctl', content: [{ s }] })))).toContainEqual({
        path: `elements.${last}.content.0.s`,
        code: 'invalid_characters',
      });
    });

    it('keeps Bangla written with ZWNJ and ZWJ (র‌্যাব, ক্‍ষ)', () => {
      for (const s of ['র‌্যাব', 'ক্‍ষ']) {
        expect(parse(withElement(text({ id: 'zw', content: [{ s }] }))).ok, s).toBe(true);
      }
    });

    it('keeps line breaks, tabs, Bangla, emoji and other scripts', () => {
      const s = 'প্রথম লাইন\nদ্বিতীয়\tলাইন 😀 العربية';
      expect(parse(withElement(text({ id: 'ok', content: [{ s }] }))).ok).toBe(true);
    });

    it('accepts markup as a plain static string', () => {
      const markup = '<img src=x onerror=alert(1)>';
      const result = parse(withElement(text({ id: 'markup', content: [{ s: markup }] })));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const el = result.value.elements.at(-1)!;
        expect(el.type === 'text' && el.content).toEqual([{ s: markup }]);
      }
    });

    it('refuses the display face in a weight it does not have', () => {
      expect(
        issues(withElement(text({ id: 'disp', font: 'display', weight: 700 }))),
      ).toContainEqual({ path: `elements.${last}.weight`, code: 'font_weight' });
    });

    it('refuses a watermark over 30 % opaque', () => {
      expect(
        issues(withElement(text({ id: 'wm', layer: 'watermark', opacity: 31 }))),
      ).toContainEqual({ path: `elements.${last}.opacity`, code: 'watermark_opacity' });
    });
  });

  describe('QR', () => {
    const qr = (over: Record<string, unknown> = {}) => ({
      id: 'qr2',
      type: 'qr',
      x: 400,
      y: 300,
      w: 160,
      h: 160,
      rotate: 0,
      opacity: 100,
      layer: 'normal',
      showCode: false,
      ...over,
    });
    const withoutQr = () => ({
      ...idFront(),
      elements: idFront().elements.filter((e) => e.type !== 'qr'),
    });

    it('refuses two QRs on one side', () => {
      expect(issues(withElement(qr()))).toContainEqual({
        path: `elements.${last}`,
        code: 'qr_count',
      });
    });

    it('refuses a QR on an admit card', () => {
      expect(
        issues({ ...withoutQr(), elements: [...withoutQr().elements, qr()] }, 'ADMIT_CARD'),
      ).toContainEqual({ path: `elements.${withoutQr().elements.length}`, code: 'qr_not_allowed' });
    });

    it('refuses a QR of 11 mm', () => {
      const side = { ...withoutQr(), elements: [...withoutQr().elements, qr({ w: 110, h: 110 })] };
      expect(issues(side)).toContainEqual({
        path: `elements.${withoutQr().elements.length}.w`,
        code: 'qr_size',
      });
    });

    it('refuses a QR whose height is neither its width nor its width + 4 mm', () => {
      const add = (over: Record<string, unknown>) => ({
        ...withoutQr(),
        elements: [...withoutQr().elements, qr(over)],
      });
      const at = `elements.${withoutQr().elements.length}.h`;
      expect(issues(add({ h: 170 }))).toContainEqual({ path: at, code: 'qr_shape' });
      expect(issues(add({ h: 200 }))).toContainEqual({ path: at, code: 'qr_shape' });
      expect(parse(add({ h: 200, showCode: true })).ok).toBe(true);
      expect(issues(add({ h: 160, showCode: true }))).toContainEqual({
        path: at,
        code: 'qr_shape',
      });
    });
  });

  describe('marksheet bands', () => {
    const header = text({ id: 'h', x: 100, y: 100, w: 1000, h: 100 });
    const sheet = (elements: unknown[], bands: unknown = { header: 400, footer: 300 }) => ({
      v: 1,
      background: null,
      bands,
      elements,
    });
    const marksheet = (input: unknown) => parseLayout('MARKSHEET', 'A4', 'PORTRAIT', input);

    it('accepts elements in the header and footer bands', () => {
      const footer = text({ id: 'f', x: 100, y: 2700, w: 1000, h: 100 });
      expect(marksheet(sheet([header, footer])).ok).toBe(true);
    });

    it('refuses an element in the body', () => {
      const body = text({ id: 'b', x: 100, y: 1000, w: 1000, h: 100 });
      const result = marksheet(sheet([header, body]));
      expect(result.ok ? [] : result.issues).toContainEqual({
        path: 'elements.1',
        code: 'outside_bands',
      });
    });

    it('allows a watermark across the body', () => {
      const wm = text({
        id: 'w',
        x: 100,
        y: 1000,
        w: 1000,
        h: 100,
        layer: 'watermark',
        opacity: 20,
      });
      expect(marksheet(sheet([header, wm])).ok).toBe(true);
    });

    it('refuses a marksheet without bands, and bands on another kind', () => {
      const result = marksheet(sheet([header], null));
      expect(result.ok ? [] : result.issues).toContainEqual({
        path: 'bands',
        code: 'bands_required',
      });
      expect(issues({ ...idFront(), bands: { header: 100, footer: 100 } })).toContainEqual({
        path: 'bands',
        code: 'bands_not_allowed',
      });
    });
  });

  it('refuses duplicate element ids', () => {
    expect(issues(withElement(text()))).toContainEqual({
      path: `elements.${last}.id`,
      code: 'duplicate_id',
    });
  });

  it('refuses the exam routine block outside an admit card', () => {
    const block = {
      id: 'routine',
      type: 'block',
      x: 100,
      y: 100,
      w: 400,
      h: 200,
      rotate: 0,
      opacity: 100,
      layer: 'normal',
      block: 'exam_routine',
    };
    expect(issues(withElement(block))).toContainEqual({
      path: `elements.${last}.block`,
      code: 'block_not_allowed',
    });
    const admit = { v: 1, background: null, bands: null, elements: [block] };
    expect(layoutSchema('ADMIT_CARD', 'A5', 'LANDSCAPE').safeParse(admit).success).toBe(true);
  });
});
