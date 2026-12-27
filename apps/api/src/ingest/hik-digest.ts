import { createHash, randomBytes } from 'node:crypto';
import { HIK_REALM, HIK_USER_RE } from '@jantrik/shared';

/**
 * HTTP digest authentication for Hikvision terminals (RFC 7616 with MD5 and qop "auth", as the
 * terminal's `httpAuthenticationMethod` MD5digest does; P2-10.14). The receiver only reads the
 * header and makes nonces: the response is checked inside the database against the HA1 it keeps
 * (ingest_hik_* functions), so no secret ever reaches this process.
 */

/** A nonce the receiver issues: 128 random bits, base64url. */
export const HIK_NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
/** The longest Authorization header read; a terminal's is about 300 characters. */
const MAX_HEADER = 1024;

export const newNonce = (): string => randomBytes(16).toString('base64url');

/** The `WWW-Authenticate` of a 401: `stale` when the nonce had expired (the password was fine). */
export function digestChallenge(nonce: string, stale = false): string {
  return (
    `Digest realm="${HIK_REALM}", qop="auth", nonce="${nonce}", algorithm=MD5` +
    (stale ? ', stale=true' : '')
  );
}

/** What the database checks, as the terminal sent it (HA2 computed here: it holds no secret). */
export interface DigestFields {
  user: string;
  nonce: string;
  /** Eight lower-case hex digits, as sent (the response covers this text). */
  nc: string;
  /** `nc` as a number, for the replay check. */
  count: number;
  cnonce: string;
  ha2: string;
  response: string;
}

export type DigestHeader =
  { kind: 'none' } | { kind: 'malformed' } | { kind: 'digest'; fields: DigestFields };

/**
 * The request's `Authorization` header. `none`: absent, or another scheme (it starts every
 * exchange: the 401 that follows is not counted). `malformed`: Digest, but not ours: a parameter
 * repeated or missing, another realm, algorithm or qop, a `uri` that is not this request's, or a
 * field not in its form (counted as a refusal). Values are never logged.
 */
export function readDigest(
  header: string | string[] | undefined,
  request: { method: string; uri: string },
): DigestHeader {
  if (header === undefined) return { kind: 'none' };
  if (Array.isArray(header)) return { kind: 'malformed' };
  const text = header.trim();
  const scheme = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!scheme || scheme[1]!.toLowerCase() !== 'digest') return { kind: 'none' };
  if (text.length > MAX_HEADER) return { kind: 'malformed' };
  const params = parseParams(scheme[2] ?? '');
  if (!params) return { kind: 'malformed' };
  const get = (name: string) => params.get(name);
  const algorithm = get('algorithm');
  const user = get('username');
  const nonce = get('nonce');
  const nc = get('nc');
  const cnonce = get('cnonce');
  const response = get('response');
  if (
    get('realm') !== HIK_REALM ||
    get('uri') !== request.uri ||
    get('qop')?.toLowerCase() !== 'auth' ||
    (algorithm !== undefined && algorithm.toUpperCase() !== 'MD5') ||
    user === undefined ||
    !HIK_USER_RE.test(user) ||
    nonce === undefined ||
    !HIK_NONCE_RE.test(nonce) ||
    nc === undefined ||
    !/^[0-9a-f]{8}$/.test(nc) ||
    cnonce === undefined ||
    !/^[!#-~]{1,64}$/.test(cnonce) ||
    response === undefined ||
    !/^[0-9a-f]{32}$/.test(response)
  ) {
    return { kind: 'malformed' };
  }
  return {
    kind: 'digest',
    fields: {
      user,
      nonce,
      nc,
      count: parseInt(nc, 16),
      cnonce,
      ha2: md5(`${request.method}:${request.uri}`),
      response,
    },
  };
}

const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest('hex');

/**
 * `name=value` or `name="quoted \" value"`, separated by commas. Null for anything else, or a
 * name given twice. Names are compared in lower case.
 */
function parseParams(text: string): Map<string, string> | null {
  const out = new Map<string, string>();
  const re = /\s*([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s",]+))\s*(,|$)/y;
  let at = 0;
  while (at < text.length) {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m) return null;
    const name = m[1]!.toLowerCase();
    if (out.has(name)) return null;
    out.set(name, m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3]!);
    at = re.lastIndex;
    if (m[4] === '') break;
  }
  return out;
}
