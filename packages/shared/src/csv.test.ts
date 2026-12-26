import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from './csv.js';

describe('csvCell', () => {
  it('neutralises formulas', () => {
    expect(csvCell('=HYPERLINK("http://x","click")')).toBe(`"'=HYPERLINK(""http://x"",""click"")"`);
    expect(csvCell('+8801711000001')).toBe("'+8801711000001");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tcmd')).toBe("'\tcmd");
  });

  it('quotes commas, quotes and newlines; leaves plain text', () => {
    expect(csvCell('তাসনিম রহমান')).toBe('তাসনিম রহমান');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(42)).toBe('42');
  });

  it('toCsv adds a BOM and CRLF', () => {
    expect(
      toCsv([
        ['a', 'b'],
        ['=1', 'c'],
      ]),
    ).toBe("﻿a,b\r\n'=1,c\r\n");
  });
});

describe('csvCell: negative numbers stay numbers (the owner, 20 Dec 2026)', () => {
  it('a cell that is exactly an ASCII number is written as is, a minus included', () => {
    expect(csvCell('-120.00')).toBe('-120.00');
    expect(csvCell('-5')).toBe('-5');
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(-120.5)).toBe('-120.5');
    expect(csvCell('-0.01')).toBe('-0.01');
    expect(csvCell('120.00')).toBe('120.00');
    expect(toCsv([['-120.00', '-5', 'x']])).toBe('\uFEFF-120.00,-5,x\r\n');
  });

  it('every other cell that starts with = + - @ tab or CR is still escaped as before', () => {
    for (const v of [
      '-1+1',
      '-cmd',
      '=1',
      '+1',
      '@x',
      '-1e5',
      '- 5',
      '-',
      '-.5',
      '-5.',
      '--5',
      '-5,5',
      '-১২০',
      '-0x10',
      '\t-5',
      '\r-5',
    ]) {
      const quoted = /[",\r\n]/.test(v);
      expect(csvCell(v), JSON.stringify(v)).toBe(quoted ? `"'${v}"` : `'${v}`);
    }
    // A line break after the number is no number: escaped and quoted.
    expect(csvCell('-5\n=1')).toBe(`"'-5\n=1"`);
    expect(csvCell(-1e21)).toBe("'-1e+21");
  });
});
