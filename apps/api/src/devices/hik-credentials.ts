import { createHash, randomBytes, randomInt } from 'node:crypto';
import { HIK_REALM, type HikCredentials } from '@jantrik/shared';

/** What the database keeps of a Hikvision terminal's credentials: never the key or password. */
export interface StoredHikCredentials {
  hikKeyHash: string;
  hikUser: string;
  hikDigestHa1: string;
}

const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';

const pick = (alphabet: string) => alphabet[randomInt(alphabet.length)]!;

/**
 * A new key, user name and password for a Hikvision terminal (P2-10.3, P2-10.14), and what is
 * kept of them: the key's SHA-256 and HA1 = MD5(user:realm:password). The key is 128 random bits
 * (base64url, 22 characters); the user name `jt` and 8 lower-case letters and digits; the
 * password 16 letters and digits without look-alikes (about 93 bits), with at least one of each
 * kind, as terminals' password rules often ask.
 */
export function newHikCredentials(): { shown: HikCredentials; stored: StoredHikCredentials } {
  const key = randomBytes(16).toString('base64url');
  const user = `jt${Array.from({ length: 8 }, () => pick(LOWER + DIGITS)).join('')}`;
  const all = LOWER + UPPER + DIGITS;
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS)];
  while (chars.length < 16) chars.push(pick(all));
  // Shuffle, so the three kinds are not always first.
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  const password = chars.join('');
  return {
    shown: { key, user, password },
    stored: {
      hikKeyHash: createHash('sha256').update(key, 'utf8').digest('hex'),
      hikUser: user,
      hikDigestHa1: createHash('md5').update(`${user}:${HIK_REALM}:${password}`).digest('hex'),
    },
  };
}
