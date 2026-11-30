import { createHash, createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { encodeVerifyCode, VERIFY_CODE_BYTES } from '@jantrik/shared';
import type { Env } from '../config/env.js';
import { unsafeOrigin } from '../config/production-env.js';

/** Where the QR points outside production when WEB_PUBLIC_URL is not set (the dev web app). */
const DEV_WEB_URL = 'http://localhost:3000';

/**
 * The key verification codes are derived with (decision P9-S): DOCUMENT_CODE_KEY, required in
 * production; development and tests derive one from OTP_PEPPER (as platformKeys() does for
 * PLATFORM_TOTP_KEY), so they need no new line.
 */
export function documentCodeKey(env: {
  NODE_ENV?: string | undefined;
  DOCUMENT_CODE_KEY?: string | undefined;
  OTP_PEPPER?: string | undefined;
}): string {
  if (env.DOCUMENT_CODE_KEY) return env.DOCUMENT_CODE_KEY;
  if (env.NODE_ENV === 'production') throw new Error('DOCUMENT_CODE_KEY is required in production');
  if (!env.OTP_PEPPER) throw new Error('DOCUMENT_CODE_KEY (or OTP_PEPPER) is required');
  return createHash('sha256').update(`dev-document-code:${env.OTP_PEPPER}`).digest('hex');
}

/** A document's code: its text (the QR's, never stored), its SHA-256 (stored) and its address. */
export interface DocumentCode {
  text: string;
  hash: Buffer;
  url: string;
}

/**
 * Verification codes (sprint 1 P9a, decision P9-C): `HMAC-SHA256(key, "jantrik/doc-code/v1:" +
 * id)`, its first 16 bytes (128 bits), computed when the row is created and again for every
 * reprint, so a reprinted paper carries the same QR. Only `SHA-256(code)` is stored, with the key's
 * fingerprint: a reprint under another key is refused (409 CODE_KEY_CHANGED) instead of printing a
 * QR that does not verify. Verifying never needs the key. The code is never logged, audited, put
 * in Redis or in a job.
 */
export class DocumentCodes {
  /** The first 8 hex characters of HMAC(key, "jantrik/doc-code/fingerprint"). */
  readonly fingerprint: string;
  private readonly base: string;

  constructor(
    private readonly key: string,
    webPublicUrl: string,
    opts: { production?: boolean } = {},
  ) {
    if (key.length < 32) throw new Error('DOCUMENT_CODE_KEY must be at least 32 characters');
    // The QR's base is printed for good: in production only an https origin (review of #56, 2;
    // env.ts refuses the rest at start-up too).
    const why = opts.production ? unsafeOrigin(webPublicUrl) : null;
    if (why)
      throw new Error(`WEB_PUBLIC_URL must be an https origin for document QR codes: ${why}`);
    this.fingerprint = createHmac('sha256', key)
      .update('jantrik/doc-code/fingerprint')
      .digest('hex')
      .slice(0, 8);
    this.base = webPublicUrl.replace(/\/+$/, '');
  }

  /** SHA-256 of a code's 16 bytes: what issued_documents.verify_code_hash holds. */
  static hashOf(code: Uint8Array): Buffer {
    return createHash('sha256').update(code).digest();
  }

  forDocument(id: string): DocumentCode {
    const code = createHmac('sha256', this.key)
      .update(`jantrik/doc-code/v1:${id}`)
      .digest()
      .subarray(0, VERIFY_CODE_BYTES);
    const text = encodeVerifyCode(code);
    return { text, hash: DocumentCodes.hashOf(code), url: `${this.base}/v/${text}` };
  }
}

/** The app's DocumentCodes, from the environment (tests may override the provider). */
export const documentCodesProvider = {
  provide: DocumentCodes,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): DocumentCodes =>
    new DocumentCodes(
      documentCodeKey({
        NODE_ENV: config.get('NODE_ENV', { infer: true }),
        DOCUMENT_CODE_KEY: config.get('DOCUMENT_CODE_KEY', { infer: true }),
        OTP_PEPPER: config.get('OTP_PEPPER', { infer: true }),
      }),
      config.get('WEB_PUBLIC_URL', { infer: true }) ?? DEV_WEB_URL,
      { production: config.get('NODE_ENV', { infer: true }) === 'production' },
    ),
};
