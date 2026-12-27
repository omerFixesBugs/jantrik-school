import { createHash } from 'node:crypto';
import { HIK_NONCE_RE, digestChallenge, newNonce, readDigest } from './hik-digest.js';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const URI = '/hik/AbCdEfGhIjKlMnOpQrStUv';
const NONCE = 'n0nce_n0nce-n0nce_n0nc';
const request = { method: 'POST', uri: URI };

/** A terminal's header, with any field replaced or left out (undefined). */
function header(over: Record<string, string | undefined> = {}): string {
  const fields: Record<string, string | undefined> = {
    username: '"jtabc12345"',
    realm: '"Jantrik"',
    nonce: `"${NONCE}"`,
    uri: `"${URI}"`,
    algorithm: 'MD5',
    qop: 'auth',
    nc: '0000000a',
    cnonce: '"0a4f113b"',
    response: `"${'ab'.repeat(16)}"`,
    ...over,
  };
  return (
    'Digest ' +
    Object.entries(fields)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ')
  );
}

describe('the digest challenge', () => {
  it('names the realm, qop auth, MD5 and a fresh 128-bit nonce; stale when asked', () => {
    const a = newNonce();
    const b = newNonce();
    expect(a).toMatch(HIK_NONCE_RE);
    expect(a).not.toBe(b);
    expect(digestChallenge(a)).toBe(
      `Digest realm="Jantrik", qop="auth", nonce="${a}", algorithm=MD5`,
    );
    expect(digestChallenge(a, true)).toBe(
      `Digest realm="Jantrik", qop="auth", nonce="${a}", algorithm=MD5, stale=true`,
    );
  });
});

describe('reading Authorization', () => {
  it('reads a terminal header: fields as sent, nc as a number, HA2 of method and uri', () => {
    expect(readDigest(header(), request)).toEqual({
      kind: 'digest',
      fields: {
        user: 'jtabc12345',
        nonce: NONCE,
        nc: '0000000a',
        count: 10,
        cnonce: '0a4f113b',
        ha2: md5(`POST:${URI}`),
        response: 'ab'.repeat(16),
      },
    });
    // GET has its own HA2; quoted qop and algorithm, any order and spacing are fine.
    const get = readDigest(
      `digest   qop="auth",algorithm="MD5" , ${header()
        .slice(7)
        .replace(/, (qop|algorithm)=[^,]*/g, '')}`,
      { method: 'GET', uri: URI },
    );
    expect(get.kind === 'digest' && get.fields.ha2).toBe(md5(`GET:${URI}`));
    // No algorithm means MD5.
    expect(readDigest(header({ algorithm: undefined }), request).kind).toBe('digest');
  });

  it('none: no header, or another scheme (every exchange starts so)', () => {
    expect(readDigest(undefined, request)).toEqual({ kind: 'none' });
    expect(readDigest('Basic anRhYmM6eHl6', request)).toEqual({ kind: 'none' });
    expect(readDigest('Bearer x', request)).toEqual({ kind: 'none' });
  });

  it('malformed: not ours, a field out of form, repeated, or too long', () => {
    const bad: string[] = [
      header({ realm: '"Other"' }),
      header({ uri: '"/hik/OtherKeyOtherKeyOther"' }),
      header({ uri: `"${URI}?x=1"` }),
      header({ qop: 'auth-int' }),
      header({ qop: undefined }),
      header({ algorithm: 'SHA-256' }),
      header({ algorithm: 'MD5-sess' }),
      header({ username: '"JT-ABC"' }),
      header({ username: undefined }),
      header({ nonce: '"short"' }),
      header({ nc: '1' }),
      header({ nc: '0000000A' }),
      header({ cnonce: '""' }),
      header({ cnonce: `"${'c'.repeat(65)}"` }),
      header({ response: '"XYZ"' }),
      header({ response: `"${'AB'.repeat(16)}"` }),
      `${header()}, nonce="${NONCE}"`,
      `${header()} junk`,
      `${header()}, opaque="${'o'.repeat(1100)}"`,
      'Digest',
      'Digest username',
    ];
    for (const h of bad)
      expect(readDigest(h, request), h.slice(0, 80)).toEqual({ kind: 'malformed' });
    expect(readDigest([header(), header()], request)).toEqual({ kind: 'malformed' });
  });

  it('unescapes quoted values', () => {
    const r = readDigest(header({ cnonce: '"a\\-b"', username: '"jt\\abc1234"' }), request);
    expect(r.kind === 'digest' && [r.fields.cnonce, r.fields.user]).toEqual(['a-b', 'jtabc1234']);
  });
});
