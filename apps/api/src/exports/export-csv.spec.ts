import { exportCsvCell, exportCsvLine } from './export-csv.js';

// The export's CSV cells (docs/exit.md → Format): values as stored, quoted where needed, and a
// leading apostrophe on anything a spreadsheet could run as a formula; only real phone numbers
// and real numbers are left as they are (review round 1 of #58, nit 14).

describe('export CSV cells', () => {
  it('leaves real phone numbers and real numbers as they are', () => {
    for (const v of ['+8801711000101', '01711000101', '+880 1711 000101', '-5', '-12.50', '42']) {
      expect(exportCsvCell(v), v).toBe(v);
    }
  });

  it('neutralises formulas, arithmetic included', () => {
    for (const v of [
      '=1+1',
      '-1+cmd',
      '@SUM(1)',
      '+880 1711-000000a',
      '-1-1',
      '+1/0',
      '-12:30',
      '+5-2-3',
      '\t=1',
    ]) {
      expect(exportCsvCell(v).replace(/^"/, '').startsWith("'"), v).toBe(true);
    }
  });

  it('quotes commas, quotes, line breaks and edge spaces', () => {
    expect(exportCsvCell('a,b')).toBe('"a,b"');
    expect(exportCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(exportCsvCell('a\nb')).toBe('"a\nb"');
    expect(exportCsvCell(' a')).toBe('" a"');
    expect(exportCsvCell(null)).toBe('');
    expect(exportCsvLine(['শাপলা', null, '1'])).toBe('শাপলা,,1\r\n');
  });
});
