import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { ImageService, Slots, imageFailure, processImage, sniffImage } from './image.service.js';

// docs/files.md: what an upload becomes before it is stored. Test images are made with sharp.

const noise = (width: number, height: number, channels: 3 | 4 = 3) =>
  sharp(randomBytes(width * height * channels), { raw: { width, height, channels } });

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse?: () => { code?: string } }).getResponse?.().code ?? String(e);
  }
  return 'resolved';
};

/** A valid PNG header (IHDR) declaring width × height, with a tiny IDAT: a decompression bomb. */
function pngClaiming(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(width + 1))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('processImage', () => {
  it.each(['jpeg', 'png', 'webp'] as const)(
    'a %s photo becomes a JPEG within 600 × 800 and 200 KB',
    async (format) => {
      const input = await noise(1200, 1600).toFormat(format).toBuffer();
      const out = await processImage('STUDENT_PHOTO', input);
      expect(out.mime).toBe('image/jpeg');
      expect(out.bytes.length).toBeLessThanOrEqual(200 * 1024);
      expect(out.width).toBeLessThanOrEqual(600);
      expect(out.height).toBeLessThanOrEqual(800);
      const meta = await sharp(out.bytes).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', out.width, out.height]);
    },
  );

  it('a large, detailed photo (3000 × 2000 of noise) still fits the cap', async () => {
    const input = await noise(3000, 2000).jpeg({ quality: 95 }).toBuffer();
    const out = await processImage('STUDENT_PHOTO', input);
    expect(out.bytes.length).toBeLessThanOrEqual(200 * 1024);
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(800);
  });

  it('a small photo is not enlarged', async () => {
    const out = await processImage('STUDENT_PHOTO', await noise(120, 160).png().toBuffer());
    expect([out.width, out.height]).toEqual([120, 160]);
  });

  it('strips EXIF (GPS included) after turning the photo upright', async () => {
    const input = await noise(400, 200)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExif({
        IFD0: { Make: 'PhoneCo', Model: 'X1' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '23/1 48/1 0/1' },
      })
      .toBuffer();
    const before = await sharp(input).metadata();
    expect(before.exif).toBeDefined();
    expect(before.orientation).toBe(6);
    expect(input.includes(Buffer.from('PhoneCo'))).toBe(true);
    const out = await processImage('STUDENT_PHOTO', input);
    const after = await sharp(out.bytes).metadata();
    expect(after.exif).toBeUndefined();
    expect(after.icc).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    expect(out.bytes.includes(Buffer.from('PhoneCo'))).toBe(false);
    // Rotated a quarter turn: 400 × 200 becomes 200 × 400.
    expect([out.width, out.height]).toEqual([200, 400]);
  });

  it('a transparent logo stays transparent (PNG), within 512 × 512 and 100 KB', async () => {
    const pixels = Buffer.alloc(800 * 800 * 4); // fully transparent…
    for (let i = 0; i < 200 * 800 * 4; i += 4) pixels.set([20, 90, 60, 255], i); // …but a band
    const input = await sharp(pixels, { raw: { width: 800, height: 800, channels: 4 } })
      .png()
      .toBuffer();
    const out = await processImage('LOGO', input);
    expect(out.mime).toBe('image/png');
    expect(out.bytes.length).toBeLessThanOrEqual(100 * 1024);
    expect([out.width, out.height]).toEqual([512, 512]);
    expect((await sharp(out.bytes).metadata()).hasAlpha).toBe(true);
  });

  it('a seal too detailed for a PNG under 100 KB is stored as WebP', async () => {
    const out = await processImage('SEAL', await noise(512, 512).png().toBuffer());
    expect(out.bytes.length).toBeLessThanOrEqual(100 * 1024);
    expect(out.mime).toBe('image/webp');
  });

  it.each(['STUDENT_PHOTO', 'LOGO', 'SEAL', 'SIGNATURE'] as const)(
    'even pure noise (the worst case) is done well inside the request time: %s',
    async (kind) => {
      const input = await noise(2400, 2400, 4).png({ compressionLevel: 1 }).toBuffer();
      const started = Date.now();
      const out = await processImage(kind, input);
      expect(out.bytes.length).toBeLessThanOrEqual(
        kind === 'STUDENT_PHOTO' ? 200 * 1024 : 100 * 1024,
      );
      expect(Date.now() - started).toBeLessThan(8_000);
    },
  );

  it('a bazar memo (BZ-10) stays readable: a JPEG with its long side 1600 px, under 256 KB', async () => {
    // A phone photo of a paper memo: dark handwriting-like strokes on off-white, 3000 × 4000.
    const lines = Array.from(
      { length: 60 },
      (_, i) =>
        `<path d="M ${150 + (i % 7) * 20} ${200 + i * 60} q 400 ${(i % 5) * 9 - 18} 2600 ${(i % 3) * 7}" stroke="#222" stroke-width="9" fill="none"/>`,
    ).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="4000"><rect width="3000" height="4000" fill="#f3efe6"/>${lines}</svg>`;
    const input = await sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
    const out = await processImage('BAZAR_MEMO', input);
    expect(out.mime).toBe('image/jpeg');
    expect(out.bytes.length).toBeLessThanOrEqual(256 * 1024);
    expect([out.width, out.height]).toEqual([1200, 1600]);
  });

  it('a bazar memo of pure noise (the worst case) still fits, in time', async () => {
    const input = await noise(2400, 2400, 3).png({ compressionLevel: 1 }).toBuffer();
    const started = Date.now();
    const out = await processImage('BAZAR_MEMO', input);
    expect(out.mime).toBe('image/jpeg');
    expect(out.bytes.length).toBeLessThanOrEqual(256 * 1024);
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(1600);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it('a diary photo (HW-8) of pure noise still fits 250 KB in a 1600 px box, in time', async () => {
    const input = await noise(3000, 4000, 3).jpeg({ quality: 95 }).toBuffer();
    const started = Date.now();
    const out = await processImage('DIARY_IMAGE', input);
    expect(out.mime).toBe('image/jpeg');
    expect(out.bytes.length).toBeLessThanOrEqual(250 * 1024);
    expect([out.width, out.height]).toEqual([1200, 1600]);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it('a diary photo: its location and camera are gone; a PDF and an HEIC are refused', async () => {
    const input = await noise(800, 600)
      .jpeg()
      .withExif({
        IFD0: { Make: 'PhoneCo' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '23/1 48/1 0/1' },
      })
      .toBuffer();
    const out = await processImage('DIARY_IMAGE', input);
    expect(out.bytes.includes(Buffer.from('PhoneCo'))).toBe(false);
    expect((await sharp(out.bytes).metadata()).exif).toBeUndefined();
    const pdf = Buffer.from('%PDF-1.7 1 0 obj << /Type /Catalog >> endobj %%EOF', 'latin1');
    // An HEIC's first box: size, 'ftyp', brand 'heic'.
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypheic', 'latin1'),
      Buffer.alloc(12),
    ]);
    for (const bad of [pdf, heic]) {
      expect(await code(processImage('DIARY_IMAGE', bad))).toBe('IMAGE_INVALID');
    }
  });

  it("a question's diagram (P2-2.3) stays a sharp PNG on white; a noisy photo becomes a JPEG", async () => {
    const lines = Array.from(
      { length: 12 },
      (_, i) =>
        `<line x1="${100 + i * 150}" y1="100" x2="${1900 - i * 100}" y2="1400" stroke="#000" stroke-width="6"/>`,
    ).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1500">${lines}<circle cx="1000" cy="750" r="300" fill="none" stroke="#000" stroke-width="6"/></svg>`;
    // Transparent around the lines: flattened onto white, as it prints.
    const diagram = await processImage(
      'QUESTION_IMAGE',
      await sharp(Buffer.from(svg)).png().toBuffer(),
    );
    expect(diagram.mime).toBe('image/png');
    expect(diagram.bytes.length).toBeLessThanOrEqual(250 * 1024);
    expect([diagram.width, diagram.height]).toEqual([1600, 1200]);
    const corner = await sharp(diagram.bytes)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect([...corner].slice(0, 3)).toEqual([255, 255, 255]);

    const photo = await processImage(
      'QUESTION_IMAGE',
      await noise(3000, 4000, 3).jpeg({ quality: 95 }).toBuffer(),
    );
    expect(photo.mime).toBe('image/jpeg');
    expect(photo.bytes.length).toBeLessThanOrEqual(250 * 1024);
  });

  it('a website picture (P2-8c.12) is a WebP within 1600 px and 250 KB, on white', async () => {
    // A smooth photo with a transparent corner: WebP, shrunk into the box, flattened onto white.
    const gradient = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="3200" height="2400"><defs><linearGradient id="g"><stop offset="0" stop-color="#1a7f5a"/><stop offset="1" stop-color="#f4c430"/></linearGradient></defs><rect x="200" y="200" width="3000" height="2200" fill="url(#g)"/></svg>`,
    );
    const photo = await processImage('WEBSITE_IMAGE', await sharp(gradient).png().toBuffer());
    expect(photo.mime).toBe('image/webp');
    expect([photo.width, photo.height]).toEqual([1600, 1200]);
    expect(photo.bytes.length).toBeLessThanOrEqual(250 * 1024);
    const corner = await sharp(photo.bytes)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect([...corner].slice(0, 3).every((v) => v > 245)).toBe(true);
    // Noise that no WebP fits still ends within the cap, as WebP or JPEG.
    const noisy = await processImage(
      'WEBSITE_IMAGE',
      await noise(3000, 4000, 3).jpeg({ quality: 95 }).toBuffer(),
    );
    expect(['image/webp', 'image/jpeg']).toContain(noisy.mime);
    expect(noisy.bytes.length).toBeLessThanOrEqual(250 * 1024);
  });

  it('a signature is a PNG within 600 × 240', async () => {
    const out = await processImage('SIGNATURE', await noise(1200, 400).jpeg().toBuffer());
    expect(out.mime).toBe('image/png');
    expect(out.bytes.length).toBeLessThanOrEqual(100 * 1024);
    expect(out.width).toBeLessThanOrEqual(600);
    expect(out.height).toBeLessThanOrEqual(240);
  });

  it('refuses a text file, a GIF, an SVG and a truncated JPEG', async () => {
    const jpg = await noise(300, 300).jpeg().toBuffer();
    const gif = await noise(20, 20).gif().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    for (const input of [Buffer.from('hello, not an image'), gif, svg, jpg.subarray(0, 600)]) {
      expect(await code(processImage('STUDENT_PHOTO', input))).toBe('IMAGE_INVALID');
    }
  });

  it('refuses a decompression bomb by its header, without decoding it', async () => {
    const bomb = pngClaiming(50_000, 50_000);
    expect(bomb.length).toBeLessThan(60_000);
    const started = Date.now();
    expect(await code(processImage('STUDENT_PHOTO', bomb))).toBe('IMAGE_TOO_BIG');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('sniffs only JPEG, PNG and WebP', async () => {
    expect(sniffImage(await noise(4, 4).jpeg().toBuffer())).toBe('jpeg');
    expect(sniffImage(await noise(4, 4).png().toBuffer())).toBe('png');
    expect(sniffImage(await noise(4, 4).webp().toBuffer())).toBe('webp');
    expect(sniffImage(await noise(4, 4).gif().toBuffer())).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });
});

describe('imageFailure (review round 2)', () => {
  it("maps sharp's timeout to 422 IMAGE_TIMEOUT and anything else to IMAGE_INVALID", () => {
    // sharp 0.35.5's own message (src/common.cc): "timeout: N% complete".
    const timeout = imageFailure(new Error('timeout: 37% complete'));
    expect([timeout.getStatus(), (timeout.getResponse() as { code: string }).code]).toEqual([
      422,
      'IMAGE_TIMEOUT',
    ]);
    const other = imageFailure(new Error('Input buffer contains unsupported image format'));
    expect((other.getResponse() as { code: string }).code).toBe('IMAGE_INVALID');
  });
});

describe('a support screenshot: a total deadline (review round 3)', () => {
  // The worst a screenshot can be: 2400 × 2400 of noise (the box), under 5 MB as a JPEG. It took
  // 11 encodes and 15–18 s before; now no encode starts past the 8 s deadline, nor one that its
  // own earlier try says would end past it, so the worst is the deadline and one encode begun
  // before it.
  const worst = () => noise(2400, 2400).jpeg({ quality: 70 }).toBuffer();
  const BUDGET_MS = 12_000;

  it('a phone screenshot stays a sharp PNG at its own size, at once', async () => {
    const rows = Array.from(
      { length: 30 },
      (_, i) =>
        `<rect x="40" y="${200 + i * 70}" width="1000" height="56" rx="8" fill="${i % 2 ? '#f1f5f9' : '#e0f2fe'}"/>` +
        `<text x="60" y="${238 + i * 70}" font-family="sans-serif" font-size="28" fill="#0f172a">Row ${i + 1}: marks of class ${(i % 10) + 1}, section A, entered</text>`,
    ).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="2400"><rect width="1080" height="2400" fill="#fff"/><rect width="1080" height="160" fill="#1d4ed8"/>${rows}</svg>`;
    const input = await sharp(Buffer.from(svg)).png().toBuffer();
    const started = Date.now();
    const out = await processImage('SUPPORT_SCREENSHOT', input);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(out.mime).toBe('image/png');
    expect([out.width, out.height]).toEqual([1080, 2400]);
    expect(out.bytes.length).toBeLessThanOrEqual(1024 * 1024);
  });

  it('a phone photo of a screen becomes a JPEG in the 2400 px box, well inside the deadline', async () => {
    const input = await noise(4000, 3000).blur(1.2).jpeg({ quality: 90 }).toBuffer();
    const started = Date.now();
    const out = await processImage('SUPPORT_SCREENSHOT', input);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(out.mime).toBe('image/jpeg');
    expect([out.width, out.height]).toEqual([2400, 1800]);
    expect(out.bytes.length).toBeLessThanOrEqual(1024 * 1024);
  });

  it('past its deadline nothing more is tried: 422 IMAGE_TIMEOUT', async () => {
    const input = await worst();
    const started = Date.now();
    expect(await code(processImage('SUPPORT_SCREENSHOT', input, { deadlineMs: 0 }))).toBe(
      'IMAGE_TIMEOUT',
    );
    // The decode only: not one encode began.
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('the worst case fits the cap or gets 422 IMAGE_TIMEOUT, within the budget', async () => {
    const input = await worst();
    expect(input.length).toBeLessThan(5 * 1024 * 1024);
    const started = Date.now();
    expect(['resolved', 'IMAGE_TIMEOUT']).toContain(
      await code(processImage('SUPPORT_SCREENSHOT', input)),
    );
    expect(Date.now() - started).toBeLessThan(BUDGET_MS);
  });
});

describe('PNG metadata', () => {
  it('strips EXIF from a PNG too (the eXIf chunk), whatever it becomes', async () => {
    const input = await noise(300, 300)
      .png()
      .withExif({
        IFD0: { Make: 'PhoneCo' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '23/1 48/1 0/1' },
      })
      .toBuffer();
    expect(input.includes(Buffer.from('PhoneCo'))).toBe(true);
    for (const kind of ['STUDENT_PHOTO', 'LOGO', 'SIGNATURE'] as const) {
      const out = await processImage(kind, input);
      expect(out.bytes.includes(Buffer.from('PhoneCo'))).toBe(false);
      expect((await sharp(out.bytes).metadata()).exif).toBeUndefined();
    }
  });
});

describe('Slots (the image queue)', () => {
  it('hands a freed slot to the first waiter: never more than the maximum at once', async () => {
    const slots = new Slots(2, 8);
    await slots.acquire();
    await slots.acquire();
    const third = slots.acquire();
    expect([slots.active, slots.waiting]).toEqual([2, 1]);
    slots.release(); // the slot goes to the third, not back to the pool
    const fourth = slots.acquire(); // so a newcomer waits
    await third;
    expect([slots.active, slots.waiting]).toEqual([2, 1]);
    slots.release();
    await fourth;
    expect([slots.active, slots.waiting]).toEqual([2, 0]);
  });

  it('refuses with 503 IMAGE_BUSY when the queue is full', async () => {
    const slots = new Slots(1, 2);
    await slots.acquire();
    const queued = [slots.acquire(), slots.acquire()];
    const refused = await slots
      .acquire()
      .catch((e: { getStatus(): number; getResponse(): object }) => e);
    expect((refused as { getStatus(): number }).getStatus()).toBe(503);
    expect((refused as { getResponse(): object }).getResponse()).toMatchObject({
      code: 'IMAGE_BUSY',
    });
    for (let i = 0; i < 3; i++) slots.release();
    await Promise.all(queued);
    expect([slots.active, slots.waiting]).toEqual([0, 0]);
  });
});

describe('ImageService', () => {
  it('runs at most two images at once', async () => {
    const service = new ImageService();
    const input = await noise(1600, 1200).jpeg().toBuffer();
    let peak = 0;
    // Watch the service's own counter while five run.
    const watch = setInterval(() => {
      peak = Math.max(peak, (service as unknown as { slots: Slots }).slots.active);
    }, 1);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => service.process('STUDENT_PHOTO', input)),
    );
    clearInterval(watch);
    expect(results).toHaveLength(5);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(2);
  });
});
