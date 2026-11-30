import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { QR_QUIET, qrMatrix, qrPath } from './qr-code';

// Sprint 1 P9a (decision P9-D): the QR holds WEB_PUBLIC_URL/v/<code>, byte mode, ECC M.
describe('the verification QR', () => {
  const code = '7KQ2M9XD4HTP0ZRAC1VWE8N3FB';

  it('for a base address of 40 characters it is at most version 5', () => {
    const base = 'https://verify.shapla-high-school.edu.bd';
    expect(base).toHaveLength(40);
    const m = qrMatrix(`${base}/v/${code}`);
    expect(m.version).toBeLessThanOrEqual(5);
    expect(m.size).toBeLessThanOrEqual(37);
  });

  it('draws exactly the module matrix of QRCode.create (ECC M), with a quiet zone', () => {
    const url = `http://localhost:3000/v/${code}`;
    const { size, data } = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules;
    const { path, viewBox } = qrPath(url);
    expect(viewBox).toBe(size + 2 * QR_QUIET);
    const drawn = new Set(
      [...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(
        (m) => `${Number(m[1]) - QR_QUIET},${Number(m[2]) - QR_QUIET}`,
      ),
    );
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        expect(drawn.has(`${x},${y}`)).toBe(data[y * size + x] === 1);
      }
    }
  });
});
