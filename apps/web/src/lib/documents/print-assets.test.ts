import type { Layout } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_LOAD,
  chunk,
  currentLoad,
  institutionImages,
  isObjectUrl,
  photoParts,
  photoPrintBox,
  printPixels,
  scaledSize,
  usedFaces,
} from './print-assets';

const image = (id: string, source: string, w: number, h: number, rotate = 0) => ({
  id,
  type: 'image',
  x: 0,
  y: 0,
  w,
  h,
  rotate,
  opacity: 100,
  layer: 'normal',
  source,
  fit: 'cover',
  border: null,
  radius: 0,
});
const text = (id: string, font: string, weight: number) => ({
  id,
  type: 'text',
  x: 0,
  y: 0,
  w: 100,
  h: 50,
  rotate: 0,
  opacity: 100,
  layer: 'normal',
  content: [{ s: 'x' }],
  font,
  size: 80,
  weight,
  color: '#000000',
  align: 'start',
  valign: 'top',
  lineHeight: 120,
  fit: 'wrap',
});
const side = (...elements: unknown[]) =>
  ({ v: 1, background: null, bands: null, elements }) as unknown as Layout;

describe('print assets', () => {
  it('asks for photos 20 at a time: 100 students are 5 requests', () => {
    const ids = Array.from({ length: 100 }, (_, i) => `s${i}`);
    const groups = chunk(ids, 20);
    expect(groups).toHaveLength(5);
    expect(groups.every((g) => g.length === 20)).toBe(true);
    expect(chunk(ids.slice(0, 23), 20).map((g) => g.length)).toEqual([20, 3]);
    expect(chunk([], 20)).toEqual([]);
  });

  it('scales a photo to its printed size at 300 dpi', () => {
    // 22 × 27 mm at 300 dpi: 260 × 319 px.
    expect(printPixels(220)).toBe(260);
    expect(photoPrintBox([side(image('p', 'student.photo', 220, 270))])).toEqual({
      width: 260,
      height: 319,
    });
    // The bigger of front and back; a quarter turn swaps the sides.
    expect(
      photoPrintBox([
        side(image('p', 'student.photo', 100, 120)),
        side(image('q', 'student.photo', 300, 200, 90)),
      ]),
    ).toEqual({ width: printPixels(200), height: printPixels(300) });
    expect(photoPrintBox([side(image('l', 'institute.logo', 300, 300)), null])).toBeNull();
    // A 600 × 800 photo for a 260 × 319 box: cover, never enlarged.
    expect(scaledSize({ width: 600, height: 800 }, { width: 260, height: 319 })).toEqual({
      width: 260,
      height: 347,
    });
    expect(scaledSize({ width: 200, height: 250 }, { width: 260, height: 319 })).toBeNull();
  });

  it('knows the institute images and the faces a template uses', () => {
    const front = side(
      image('l', 'institute.logo', 100, 100),
      text('a', 'display', 600),
      text('b', 'body', 400),
      text('c', 'body', 400),
    );
    const back = side(image('s', 'institute.signature', 200, 80), text('d', 'body', 700));
    expect(institutionImages([front, back]).sort()).toEqual(['logo', 'signature']);
    expect(usedFaces([front, back])).toEqual([
      { font: 'display', weight: 600 },
      { font: 'body', weight: 400 },
      { font: 'body', weight: 700 },
    ]);
  });

  it('takes from a batch answer only the requested students’ images', () => {
    const form = new FormData();
    form.append('a', new Blob([new Uint8Array([1])], { type: 'image/jpeg' }), 'a');
    form.append('b', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'b');
    form.append('x', new Blob([new Uint8Array([2])], { type: 'image/jpeg' }), 'x');
    form.append('c', 'text');
    expect([...photoParts(form, ['a', 'b', 'c']).keys()]).toEqual(['a']);
  });

  it('takes only object URLs it made', () => {
    expect(isObjectUrl('blob:http://localhost:3000/9b0f')).toBe(true);
    expect(isObjectUrl('https://evil.example/x.png')).toBe(false);
    expect(isObjectUrl('javascript:alert(1)')).toBe(false);
    expect(isObjectUrl(null)).toBe(false);
  });
});

// Review round 2 of #41: switching part kept the previous part's load (done, failed, photos), so
// Print came on before the new part's photos arrived.
describe('the load of one print', () => {
  const partOne = { part: 1 };
  const partTwo = { part: 2 };
  const done = {
    ...EMPTY_LOAD,
    key: partOne,
    photos: new Map([['s1', 'blob:http://localhost/1']]),
    institute: { 'institute.logo': 'blob:http://localhost/logo' },
    loaded: 1,
    done: true,
    failed: true,
  };

  it('belongs to the data it was loaded for', () => {
    expect(currentLoad(done, partOne)).toBe(done);
  });

  it('starts empty for other data: not done, nothing failed, no photos', () => {
    const fresh = currentLoad(done, partTwo);
    expect(fresh).toMatchObject({ key: partTwo, loaded: 0, done: false, failed: false });
    expect(fresh.photos.size).toBe(0);
    expect(fresh.institute).toEqual({});
    expect(currentLoad(done, undefined)).toMatchObject({ done: false, loaded: 0 });
  });
});
