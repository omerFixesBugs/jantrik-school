// The verification code's text (sprint 1 P9a, decision P9-C): 16 bytes (128 bits) as 26 Crockford
// base32 characters, the most significant first (so the first is 0–7). It is a secret: only its
// SHA-256 is stored, and it is printed in the QR (and under it on A4 papers, P9-R).

export const VERIFY_CODE_BYTES = 16;
export const VERIFY_CODE_LENGTH = 26;

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const VALUE = new Map([...ALPHABET].map((c, i) => [c, i]));
/** Longer typed input is refused before it is looked at. */
const MAX_TYPED = 64;

/** 16 bytes → 26 characters. */
export function encodeVerifyCode(bytes: Uint8Array): string {
  if (bytes.length !== VERIFY_CODE_BYTES) throw new Error('a verification code is 16 bytes');
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  for (let i = 0; i < VERIFY_CODE_LENGTH; i++) {
    out = ALPHABET[Number(n & 31n)]! + out;
    n >>= 5n;
  }
  return out;
}

/**
 * What a person typed or a QR held, as the canonical text: upper case, without spaces or dashes,
 * `O` read as `0`, `I` and `L` as `1`. Null when it cannot be a code (length, characters).
 */
export function normaliseVerifyCode(input: string): string | null {
  if (typeof input !== 'string' || input.length > MAX_TYPED) return null;
  const text = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (text.length !== VERIFY_CODE_LENGTH) return null;
  for (const c of text) if (!VALUE.has(c)) return null;
  // 26 characters hold 130 bits: the first may hold only the top 3 of the 128.
  if (VALUE.get(text[0]!)! > 7) return null;
  return text;
}

/** The 16 bytes of a typed or scanned code; null when it is not one. */
export function decodeVerifyCode(input: string): Uint8Array | null {
  const text = normaliseVerifyCode(input);
  if (text === null) return null;
  let n = 0n;
  for (const c of text) n = (n << 5n) | BigInt(VALUE.get(c)!);
  const out = new Uint8Array(VERIFY_CODE_BYTES);
  for (let i = VERIFY_CODE_BYTES - 1; i >= 0; i--) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
}

/** Groups of four for print: `7KQ2 M9XD 4HTP 0ZRA C1VW E8N3 FB`. */
export function groupVerifyCode(text: string): string {
  return text.replace(/(.{4})(?=.)/g, '$1 ');
}

/** Longer scanned text is refused before it is looked at (a URL with a long origin fits). */
const MAX_SCANNED = 256;

/**
 * The code in what a QR scanner (camera or USB, which types the text and Enter) or a person gave:
 * a verification URL (`…/v/<code>` on any origin; a query, fragment or trailing slash dropped) or
 * the bare code. The canonical text, or null when it holds none. The origin is not checked: only
 * the code's hash finds a document, and a code is unguessable (128 bits).
 */
export function verifyCodeFromScan(input: string): string | null {
  if (typeof input !== 'string' || input.length > MAX_SCANNED) return null;
  const text = input.trim();
  // Any case: a USB scanner with Caps Lock on types `…/V/…` (the code itself is read in any case).
  const at = text.toLowerCase().lastIndexOf('/v/');
  const tail = at >= 0 ? text.slice(at + 3).split(/[?#/]/, 1)[0]! : text;
  return normaliseVerifyCode(tail);
}
