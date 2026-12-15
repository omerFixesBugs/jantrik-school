import { describe, expect, it } from 'vitest';
import { idPart } from './ids';

describe('idPart: only a UUID goes into a documents link (DR-A)', () => {
  it('passes a UUID through unchanged, in either case', () => {
    const id = '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b';
    expect(idPart(id)).toBe(id);
    expect(idPart(id.toUpperCase())).toBe(id.toUpperCase());
  });

  it('throws on anything else', () => {
    for (const bad of [
      '',
      '..',
      '../admin',
      'a/b',
      '//evil.example',
      'javascript:alert(1)',
      '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b/../x',
      ' 0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b',
      '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b?x=1',
      '0193b2a47c1e7f009a2b3c4d5e6f7a8b',
      '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8g',
    ]) {
      expect(() => idPart(bad), bad).toThrow('Not an id');
    }
    expect(() => idPart(undefined as unknown as string)).toThrow('Not an id');
  });
});
