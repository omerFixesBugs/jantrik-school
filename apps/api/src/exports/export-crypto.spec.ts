import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import {
  EXPORT_HEADER_BYTES,
  ExportEncryptor,
  checkExportFile,
  ExportFileUnreadable,
  exportDecryptor,
  exportFileKey,
  exportKeys,
  readExportHeader,
  signExportLink,
  verifyExportLink,
} from './export-crypto.js';

// The export file at rest (chunked AES-256-GCM) and the one-time links (docs/exit.md → Storage).

const keys = exportKeys({ NODE_ENV: 'test', OTP_PEPPER: 'p'.repeat(40) });
const tenant = randomUUID();
const exportId = randomUUID();
const key = exportFileKey(keys, tenant, exportId);

function seal(plain: Buffer, chunk = 1024, writes = 7): Buffer {
  const enc = new ExportEncryptor(key, { keyId: keys.id, chunk });
  const out: Buffer[] = [];
  const step = Math.max(1, Math.ceil(plain.length / writes));
  for (let at = 0; at < plain.length; at += step)
    out.push(...enc.update(plain.subarray(at, at + step)));
  out.push(...enc.final());
  return Buffer.concat(out);
}

const H = EXPORT_HEADER_BYTES;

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
    const sealed = seal(randomBytes(3000)); // the header, then records of 1024 + 16
    const flipped = Buffer.from(sealed);
    flipped[100]! ^= 1;
    await expect(open(flipped)).rejects.toBeInstanceOf(ExportFileUnreadable);
    await expect(open(sealed.subarray(0, H + 1040))).rejects.toBeInstanceOf(ExportFileUnreadable);
    await expect(open(sealed.subarray(0, sealed.length - 1))).rejects.toBeInstanceOf(
      ExportFileUnreadable,
    );
    const swapped = Buffer.concat([
      sealed.subarray(0, H),
      sealed.subarray(H + 1040, H + 2080),
      sealed.subarray(H, H + 1040),
      sealed.subarray(H + 2080),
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
    // Flip one bit of the MAC itself: overwriting its last characters with fixed ones left it
    // unchanged whenever the random MAC already ended in them (about one run in a thousand).
    const changed = Buffer.from(mac!, 'base64url');
    changed[0] = changed[0]! ^ 1;
    for (const bad of [
      `${forged}.${mac}`,
      `${body}.${changed.toString('base64url')}`,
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

describe('the key fingerprint (review round 1 of #58, should-fix 8)', () => {
  const file = path.join(tmpdir(), `x1-check-${process.pid}.jxe`);
  afterAll(() => rmSync(file, { force: true }));

  it('is 16 hex characters of the root key, in the keys and in every file header', () => {
    expect(keys.id).toMatch(/^[0-9a-f]{16}$/);
    expect(exportKeys({ EXPORT_FILES_KEY: 'k'.repeat(40) }).id).not.toBe(keys.id);
    expect(exportKeys({ NODE_ENV: 'test', OTP_PEPPER: 'p'.repeat(40) }).id).toBe(keys.id);
    expect(readExportHeader(seal(randomBytes(10)))).toEqual({ keyId: keys.id, chunk: 1024 });
    expect(readExportHeader(Buffer.from('not an export file at all'))).toBeNull();
  });

  it('checkExportFile opens the first chunk before anything is counted or sent', async () => {
    writeFileSync(file, seal(randomBytes(5000)));
    expect(await checkExportFile(file, key, keys.id)).toBe('OK');
    // Written with another EXPORT_FILES_KEY: its header names another key.
    expect(await checkExportFile(file, key, 'ffffffffffffffff')).toBe('KEY_ROTATED');
    // The right key id, a changed first chunk.
    const bad = seal(randomBytes(5000));
    bad[H + 3]! ^= 1;
    writeFileSync(file, bad);
    expect(await checkExportFile(file, key, keys.id)).toBe('UNREADABLE');
    // Another export's key.
    writeFileSync(file, seal(randomBytes(10)));
    expect(await checkExportFile(file, exportFileKey(keys, tenant, randomUUID()), keys.id)).toBe(
      'UNREADABLE',
    );
    expect(await checkExportFile(file + '.missing', key, keys.id)).toBe('MISSING');
  });
});
