import { createHash } from 'node:crypto';
import {
  WEBSITE_LIMITS,
  WEBSITE_SNAPSHOT_VERSION,
  canonicalJson,
  type WebsiteSnapshot,
} from '@jantrik/shared';

/** A snapshot's fingerprint and size, as a publication stores them (P2-8c.29). */
export interface SnapshotDigest {
  /** SHA-256 of the canonical JSON, lower-case hex (the CHECK's format). */
  hash: string;
  /** The canonical JSON's size in UTF-8 bytes. */
  bytes: number;
}

/**
 * The snapshot's canonical JSON (object keys sorted, so a jsonb read back or a differently built
 * object gives the same text), its SHA-256 and its size. The snapshot has no time of its own, so
 * the same content always gives the same hash, and any change a visitor would see changes it.
 */
export function snapshotDigest(snapshot: WebsiteSnapshot): SnapshotDigest {
  const json = canonicalJson(snapshot);
  return {
    hash: createHash('sha256').update(json, 'utf8').digest('hex'),
    bytes: Buffer.byteLength(json, 'utf8'),
  };
}

/** Over the publication cap (WEBSITE_LIMITS.publicationBytes, 4 MB of JSON). */
export const overPublicationCap = (bytes: number): boolean =>
  bytes > WEBSITE_LIMITS.publicationBytes;

/** A stored publication's snapshot, when it still looks like one (a stored value is checked). */
export function storedSnapshot(value: unknown): WebsiteSnapshot | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const s = value as Partial<WebsiteSnapshot>;
  if (
    s.version !== WEBSITE_SNAPSHOT_VERSION ||
    !Array.isArray(s.pages) ||
    !Array.isArray(s.posts) ||
    !Array.isArray(s.pictures) ||
    !Array.isArray(s.people) ||
    !Array.isArray(s.menu)
  ) {
    return null;
  }
  return s as WebsiteSnapshot;
}

/**
 * A published snapshot with only the pictures the gallery still has (P2-8c.32): a publication
 * names pictures by their gallery id, so one deleted after publishing is gone at once (an image
 * block naming it shows nothing; a person keeps their name without the photo). Phase 3 does the
 * same when it serves the site.
 */
export function withLivePictures(
  snapshot: WebsiteSnapshot,
  live: ReadonlySet<string>,
): WebsiteSnapshot {
  const pictures = snapshot.pictures.filter((p) => live.has(p.id));
  if (pictures.length === snapshot.pictures.length) return snapshot;
  const kept = new Set(pictures.map((p) => p.id));
  return {
    ...snapshot,
    pictures,
    people: snapshot.people.map((p) =>
      p.pictureId && !kept.has(p.pictureId) ? { ...p, pictureId: null } : p,
    ),
  };
}
