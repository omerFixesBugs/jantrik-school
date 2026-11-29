import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import {
  ExportEncryptor,
  ExportFileUnreadable,
  exportDecryptor,
  exportFileKey,
  exportKeys,
  signExportLink,
  verifyExportLink,
} from './export-crypto.js';

// The export file at rest (chunked AES-256-GCM) and the one-time links (docs/exit.md → Storage).

const keys = exportKeys({ NODE_ENV: 'test', OTP_PEPPER: 'p'.repeat(40) });
const tenant = randomUUID();
const exportId = randomUUID();
const key = exportFileKey(keys, tenant, exportId);

function seal(plain: Buffer, chunk = 1024, writes = 7): Buffer {
  const enc = new ExportEncryptor(key, chunk);
  const out: Buffer[] = [];
  const step = Math.max(1, Math.ceil(plain.length / writes));
  for (let at = 0; at < plain.length; at += step) out.push(...enc.update(plain.subarray(at, at + step)));
  out.push(...enc.final());
  return Buffer.concat(out);
}

const open = (sealed: Buffer, k = key) =>
  buffer(Readable.from([sealed.subarray(0, 5), sealed.subarray(5)]).pipe(exportDecryptor(k)));

describe('export files at rest', () => {
  it.each([0, 1, 1023, 1024, 1025, 4096, 5000])('round-trips %i bytes', async (size) => {
    const plain = randomBytes(size);
    expect((await open(seal(plain))).equals(plain)).toBe(true);
  });

  it('never stores the plaintext, and the same plaintext encrypts differently each time', () => {
    const plain = Buffer.from('শাপলা উচ্চ বিদ্যালয়, +8801711000101,'.repeat(100));
    const a = seal(plain);
    expect(a.includes(Buffer.from('+8801711000101'))).toBe(false);
    expect(a.equals(seal(plain))).toBe(false);
  });

  it('does not open with another export’s key, another institute’s, or another root', async () => {
    const sealed = seal(randomBytes(3000));
    for (const other of [
      exportFileKey(keys, tenant, randomUUID()),
      exportFileKey(keys, randomUUID(), exportId),
      exportFileKey(exportKeys({ EXPORT_FILES_KEY: 'k'.repeat(40) }), tenant, exportId),
    ]) {
      await expect(open(sealed, other)).rejects.toBeInstanceOf(ExportFileUnreadable);
    }
  });

  it('refuses a changed byte, a file cut short (also at a chunk’s end) and moved chunks', async () => {
    const sealed = seal(randomBytes(3000)); // 15-byte header, then records of 1024 + 16
    const flipped = Buffer.from(sealed);
    flipped[100]! ^= 1;
    await expect(open(flipped)).rejects.toBeInstanceOf(ExportFileUnreadable);
    await expect(open(sealed.subarray(0, 15 + 1040))).rejects.toBeInstanceOf(
      ExportFileUnreadable,
    );
    await expect(open(sealed.subarray(0, sealed.length - 1))).rejects.toBeInstanceOf(
      ExportFileUnreadable,
    );
    const swapped = Buffer.concat([
      sealed.subarray(0, 15),
      sealed.subarray(15 + 1040, 15 + 2080),
      sealed.subarray(15, 15 + 1040),
      sealed.subarray(15 + 2080),
    ]);
    await expect(open(swapped)).rejects.toBeInstanceOf(ExportFileUnreadable);
    await expect(open(Buffer.from('not an export'))).rejects.toBeInstanceOf(ExportFileUnreadable);
  });

  it('needs EXPORT_FILES_KEY in production, at least 32 characters', () => {
    expect(() => exportKeys({ NODE_ENV: 'production', OTP_PEPPER: 'p'.repeat(40) })).toThrow(
      /EXPORT_FILES_KEY is required/,
    );
    expect(() => exportKeys({ EXPORT_FILES_KEY: 'short' })).toThrow(/at least 32/);
    // Not the payment or platform derivation of the same pepper.
    expect(keys.files.equals(keys.links)).toBe(false);
  });
});

describe('one-time download links', () => {
  const now = 1_800_000_000;
  const claims = { tenantId: tenant, exportId, userId: randomUUID(), expiresAt: now + 120 };

  it('verifies its own link until it expires', () => {
    const { token, claims: signed } = signExportLink(keys, claims);
    expect(verifyExportLink(keys, token, now)).toEqual(signed);
    expect(signed.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(verifyExportLink(keys, token, now + 120)).toBeNull();
    // Two links for the same export differ (their nonces).
    expect(signExportLink(keys, claims).token).not.toBe(token);
  });

  it('refuses a changed link, another key’s, and garbage', () => {
    const { token } = signExportLink(keys, claims);
    const [body, mac] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify([1, tenant, randomUUID(), claims.userId, now + 120, 'a'.repeat(22)]),
    ).toString('base64url');
    for (const bad of [
      `${forged}.${mac}`,
      `${body}.${mac!.slice(0, -2)}AA`,
      signExportLink(exportKeys({ EXPORT_FILES_KEY: 'k'.repeat(40) }), claims).token,
      '',
      'a.b.c',
      `${body}`,
      'x'.repeat(600),
    ]) {
      expect(verifyExportLink(keys, bad, now), bad.slice(0, 20)).toBeNull();
    }
  });
});
