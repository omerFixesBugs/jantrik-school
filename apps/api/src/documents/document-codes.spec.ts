import { createHash, createHmac } from 'node:crypto';
import { decodeVerifyCode, VERIFY_CODE_LENGTH } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { DocumentCodes, documentCodeKey } from './document-codes.js';

// Sprint 1 P9a (decision P9-C, P9-S): the code is derived from the row's id with a server key, so
// a reprint rebuilds the same QR, while the database keeps only its SHA-256 and the key's
// fingerprint.
describe('DocumentCodes', () => {
  const id = '019a4b2c-1d2e-7f30-8a41-b52c63d74e85';
  const codes = new DocumentCodes('k'.repeat(40), 'https://app.example.com/');

  it('the same id and key give the same 26-character code', () => {
    const one = codes.forDocument(id);
    const two = new DocumentCodes('k'.repeat(40), 'https://app.example.com').forDocument(id);
    expect(one.text).toBe(two.text);
    expect(one.text).toHaveLength(VERIFY_CODE_LENGTH);
    expect(one.hash).toEqual(two.hash);
  });

  it('is HMAC-SHA256 of the versioned id, its first 16 bytes; the hash is SHA-256 of those bytes', () => {
    const { text, hash } = codes.forDocument(id);
    const mac = createHmac('sha256', 'k'.repeat(40))
      .update(`jantrik/doc-code/v1:${id}`)
      .digest()
      .subarray(0, 16);
    expect(Buffer.from(decodeVerifyCode(text)!)).toEqual(mac);
    expect(hash).toEqual(createHash('sha256').update(mac).digest());
    expect(DocumentCodes.hashOf(decodeVerifyCode(text)!)).toEqual(hash);
    expect(hash).toHaveLength(32);
  });

  it('another key gives another code and another fingerprint', () => {
    const other = new DocumentCodes('o'.repeat(40), 'https://app.example.com');
    expect(other.forDocument(id).text).not.toBe(codes.forDocument(id).text);
    expect(other.fingerprint).not.toBe(codes.fingerprint);
    expect(codes.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(codes.fingerprint).toBe(
      createHmac('sha256', 'k'.repeat(40))
        .update('jantrik/doc-code/fingerprint')
        .digest('hex')
        .slice(0, 8),
    );
  });

  it('another id gives another code', () => {
    expect(codes.forDocument('019a4b2c-1d2e-7f30-8a41-b52c63d74e86').text).not.toBe(
      codes.forDocument(id).text,
    );
  });

  it('the address is WEB_PUBLIC_URL/v/<code>, without a doubled slash', () => {
    const { text, url } = codes.forDocument(id);
    expect(url).toBe(`https://app.example.com/v/${text}`);
  });

  it('in production, refuses an address that is not an https origin (review of #56, 2)', () => {
    for (const url of [
      'http://app.example.com',
      'ftp://app.example.com',
      'https://app.example.com/x',
    ]) {
      expect(() => new DocumentCodes('k'.repeat(40), url, { production: true }), url).toThrow(
        /WEB_PUBLIC_URL/,
      );
    }
    expect(
      new DocumentCodes('k'.repeat(40), 'https://app.example.com/', {
        production: true,
      }).forDocument(id).url,
    ).toMatch(/^https:\/\/app\.example\.com\/v\//);
    // Development and tests keep http://localhost.
    expect(() => new DocumentCodes('k'.repeat(40), 'http://localhost:3000')).not.toThrow();
  });

  it('refuses a key under 32 characters', () => {
    expect(() => new DocumentCodes('k'.repeat(31), 'https://app.example.com')).toThrow(/32/);
  });

  describe('documentCodeKey', () => {
    it('production needs DOCUMENT_CODE_KEY', () => {
      expect(() => documentCodeKey({ NODE_ENV: 'production', OTP_PEPPER: 'p'.repeat(40) })).toThrow(
        /DOCUMENT_CODE_KEY/,
      );
      expect(documentCodeKey({ NODE_ENV: 'production', DOCUMENT_CODE_KEY: 'd'.repeat(40) })).toBe(
        'd'.repeat(40),
      );
    });

    it('development and tests derive one from OTP_PEPPER, different from the pepper itself', () => {
      const key = documentCodeKey({ NODE_ENV: 'development', OTP_PEPPER: 'p'.repeat(40) });
      expect(key.length).toBeGreaterThanOrEqual(32);
      expect(key).not.toBe('p'.repeat(40));
      expect(documentCodeKey({ NODE_ENV: 'test', OTP_PEPPER: 'p'.repeat(40) })).toBe(key);
    });
  });
});
