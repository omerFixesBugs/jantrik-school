import { describe, expect, it } from 'vitest';
import { DOCUMENT_SERIAL_PREFIX, formatDocumentSerial } from './serial.js';

// Sprint 1 P9a (decision P9-E): per institute, kind and calendar year, ASCII digits always.
describe('formatDocumentSerial', () => {
  it('prints the kind, the year and at least four digits', () => {
    expect(formatDocumentSerial('TC', 2026, 7)).toBe('TC-2026-0007');
    expect(formatDocumentSerial('ID_CARD', 2026, 412)).toBe('ID-2026-0412');
    expect(formatDocumentSerial('TESTIMONIAL', 2026, 3)).toBe('TM-2026-0003');
    expect(formatDocumentSerial('MARKSHEET', 2026, 1203)).toBe('MS-2026-1203');
    expect(formatDocumentSerial('TC', 2026, 12345)).toBe('TC-2026-12345');
  });

  it('has a prefix for every registered kind and none for admit cards', () => {
    expect(Object.keys(DOCUMENT_SERIAL_PREFIX).sort()).toEqual(
      ['ID_CARD', 'MARKSHEET', 'TC', 'TESTIMONIAL'].sort(),
    );
  });
});
