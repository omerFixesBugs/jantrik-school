import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { Transform, type TransformCallback } from 'node:stream';

// The export files at rest and their download links (institute exit X1, docs/exit.md → Storage,
// decision X-E). Both keys come from EXPORT_FILES_KEY, its own secret (the shape of
// PLATFORM_TOTP_KEY and PAYMENT_CREDENTIALS_KEY): required in production, derived from OTP_PEPPER
// elsewhere.

export interface ExportKeys {
  /** The root every export's own file key is derived from. */
  files: Buffer;
  /** HMAC-SHA256 key of the one-time download links. */
  links: Buffer;
  /**
   * A one-way fingerprint of EXPORT_FILES_KEY (16 hex characters), in every file's header and on
   * its row: a file written with another key is never served or counted (KEY_ROTATED).
   */
  id: string;
}

export function exportKeys(env: {
  NODE_ENV?: string | undefined;
  EXPORT_FILES_KEY?: string | undefined;
  OTP_PEPPER?: string | undefined;
}): ExportKeys {
  let root = env.EXPORT_FILES_KEY;
  if (!root) {
    if (env.NODE_ENV === 'production') throw new Error('EXPORT_FILES_KEY is required');
    if (!env.OTP_PEPPER) throw new Error('EXPORT_FILES_KEY (or OTP_PEPPER) is required');
    root = `dev-institute-exports:${env.OTP_PEPPER}`;
  }
  if (root.length < 32) throw new Error('EXPORT_FILES_KEY must be at least 32 characters');
  const derive = (purpose: string) => createHash('sha256').update(`${purpose}:${root}`).digest();
  return {
    files: derive('institute-export-files'),
    links: derive('institute-export-links'),
    id: derive('institute-export-key-id').subarray(0, 8).toString('hex'),
  };
}

/** One export's own AES-256 key: bound to its institute and its id, so no file opens with another's. */
export function exportFileKey(keys: ExportKeys, tenantId: string, exportId: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      keys.files,
      Buffer.from(exportId, 'utf8'),
      Buffer.from(`jantrik/institute-export/v1/${tenantId}`, 'utf8'),
      32,
    ),
  );
}

// ─────────────────────────── The file format ───────────────────────────
// "JXE1", the chunk size (uint32 BE), the key's fingerprint (8 bytes) and a random 7-byte nonce
// prefix (the header, 23 bytes),
// then records of AES-256-GCM: each chunk of at most CHUNK plaintext bytes, followed by its
// 16-byte tag. A chunk's nonce is the prefix, its number (uint32 BE) and a last-chunk flag, and
// its additional data is the header; so every chunk is checked before a byte of it is sent, a
// chunk cannot move, and a file cut short anywhere (also at a chunk's end) does not open.

const MAGIC = Buffer.from('JXE1', 'ascii');
export const EXPORT_CHUNK = 64 * 1024;
const TAG = 16;
const HEADER = 23;
export const EXPORT_HEADER_BYTES = HEADER;
const KEY_ID = /^[0-9a-f]{16}$/;

function nonce(prefix: Buffer, index: number, last: boolean): Buffer {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0);
  n.writeUInt32BE(index, 7);
  n[11] = last ? 1 : 0;
  return n;
}

/** Encrypts a stream of plaintext into the format above (write, then finish once). */
export class ExportEncryptor {
  private readonly header: Buffer;
  private readonly prefix = randomBytes(7);
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private index = 0;
  private headerSent = false;
  private finished = false;

  private readonly chunk: number;

  constructor(
    private readonly key: Buffer,
    opts: { keyId: string; chunk?: number },
  ) {
    if (!KEY_ID.test(opts.keyId)) throw new Error('ExportEncryptor: bad key id');
    this.chunk = opts.chunk ?? EXPORT_CHUNK;
    const size = Buffer.alloc(4);
    size.writeUInt32BE(this.chunk);
    this.header = Buffer.concat([MAGIC, size, Buffer.from(opts.keyId, 'hex'), this.prefix]);
  }

  /** The encrypted bytes ready for `data` (whole chunks only; the rest waits). */
  update(data: Uint8Array): Buffer[] {
    if (this.finished) throw new Error('ExportEncryptor: already finished');
    const out: Buffer[] = this.takeHeader();
    this.pending.push(Buffer.from(data));
    this.pendingBytes += data.length;
    // Keep at least one byte back, so the last chunk is never a full one sent as "not last".
    while (this.pendingBytes > this.chunk) {
      const all = Buffer.concat(this.pending);
      out.push(this.seal(all.subarray(0, this.chunk), false));
      const rest = all.subarray(this.chunk);
      this.pending = [rest];
      this.pendingBytes = rest.length;
    }
    return out;
  }

  /** The last chunk (possibly empty). */
  final(): Buffer[] {
    if (this.finished) throw new Error('ExportEncryptor: already finished');
    const out = this.takeHeader();
    out.push(this.seal(Buffer.concat(this.pending), true));
    this.pending = [];
    this.pendingBytes = 0;
    this.finished = true;
    return out;
  }

  private takeHeader(): Buffer[] {
    if (this.headerSent) return [];
    this.headerSent = true;
    return [this.header];
  }

  private seal(plain: Buffer, last: boolean): Buffer {
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce(this.prefix, this.index++, last));
    cipher.setAAD(this.header);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([body, cipher.getAuthTag()]);
  }
}

export class ExportFileUnreadable extends Error {
  constructor() {
    super('The export file cannot be decrypted');
    this.name = 'ExportFileUnreadable';
  }
}

/**
 * The plaintext of an export file, chunk by chunk, each checked before it is passed on. Fails with
 * ExportFileUnreadable on another key, a changed or moved byte, or a file cut short.
 */
export function exportDecryptor(key: Buffer): Transform {
  let header: Buffer | null = null;
  let prefix: Buffer;
  let record = 0;
  let index = 0;
  let buffered = Buffer.alloc(0);

  const open = (sealed: Buffer, last: boolean): Buffer => {
    if (sealed.length < TAG) throw new ExportFileUnreadable();
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, nonce(prefix, index++, last));
      decipher.setAAD(header!);
      decipher.setAuthTag(sealed.subarray(sealed.length - TAG));
      return Buffer.concat([
        decipher.update(sealed.subarray(0, sealed.length - TAG)),
        decipher.final(),
      ]);
    } catch {
      throw new ExportFileUnreadable();
    }
  };

  return new Transform({
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      try {
        buffered = Buffer.concat([buffered, chunk]);
        if (!header) {
          if (buffered.length < HEADER) return done();
          header = buffered.subarray(0, HEADER);
          if (!header.subarray(0, 4).equals(MAGIC)) throw new ExportFileUnreadable();
          const size = header.readUInt32BE(4);
          if (size < 1 || size > 16 * 1024 * 1024) throw new ExportFileUnreadable();
          record = size + TAG;
          prefix = header.subarray(16, HEADER);
          buffered = buffered.subarray(HEADER);
        }
        // A whole record followed by more is never the last one.
        while (buffered.length > record) {
          this.push(open(buffered.subarray(0, record), false));
          buffered = buffered.subarray(record);
        }
        done();
      } catch (error) {
        done(error as Error);
      }
    },
    flush(done: TransformCallback) {
      try {
        if (!header) throw new ExportFileUnreadable();
        this.push(open(buffered, true));
        done();
      } catch (error) {
        done(error as Error);
      }
    },
  });
}

// ─────────────────────────── One-time download links ───────────────────────────

export interface ExportLinkClaims {
  tenantId: string;
  exportId: string;
  userId: string;
  /** Unix seconds. */
  expiresAt: number;
  /** 128 random bits, spent in Redis on first use. */
  nonce: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `<base64url claims>.<base64url HMAC>`: unguessable, bound to one export, one person, a time. */
export function signExportLink(
  keys: ExportKeys,
  claims: Omit<ExportLinkClaims, 'nonce'>,
): {
  token: string;
  claims: ExportLinkClaims;
} {
  const full: ExportLinkClaims = { ...claims, nonce: randomBytes(16).toString('base64url') };
  const body = Buffer.from(
    JSON.stringify([1, full.tenantId, full.exportId, full.userId, full.expiresAt, full.nonce]),
    'utf8',
  ).toString('base64url');
  const mac = createHmac('sha256', keys.links).update(`v1.${body}`).digest('base64url');
  return { token: `${body}.${mac}`, claims: full };
}

/** The claims of a link this server signed and that has not expired, or null (one answer for all). */
export function verifyExportLink(
  keys: ExportKeys,
  token: string,
  nowSeconds: number,
): ExportLinkClaims | null {
  if (token.length > 512) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]!) || !parts[1]) return null;
  const expected = createHmac('sha256', keys.links).update(`v1.${parts[0]}`).digest();
  const given = Buffer.from(parts[1], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 6 || value[0] !== 1) return null;
  const [, tenantId, exportId, userId, expiresAt, nonceValue] = value as unknown[];
  if (
    typeof tenantId !== 'string' ||
    typeof exportId !== 'string' ||
    typeof userId !== 'string' ||
    !UUID.test(tenantId) ||
    !UUID.test(exportId) ||
    !UUID.test(userId) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    typeof nonceValue !== 'string' ||
    !/^[A-Za-z0-9_-]{22}$/.test(nonceValue)
  ) {
    return null;
  }
  if (expiresAt <= nowSeconds) return null;
  return { tenantId, exportId, userId, expiresAt, nonce: nonceValue };
}

/** The header of an export file (its key's fingerprint and chunk size), or null. */
export function readExportHeader(data: Buffer): { keyId: string; chunk: number } | null {
  if (data.length < HEADER || !data.subarray(0, 4).equals(MAGIC)) return null;
  const chunk = data.readUInt32BE(4);
  if (chunk < 1 || chunk > 16 * 1024 * 1024) return null;
  return { keyId: data.subarray(8, 16).toString('hex'), chunk };
}

/**
 * Whether an open export file can be served: its header names this key and its first chunk opens
 * with the export's key. Checked before a download is counted or a byte is sent; the handle is
 * left open (the download streams from it).
 */
export async function inspectExportFile(
  handle: FileHandle,
  key: Buffer,
  keyId: string,
): Promise<'OK' | 'KEY_ROTATED' | 'UNREADABLE'> {
  const { size } = await handle.stat();
  const head = Buffer.alloc(Math.min(size, HEADER));
  await handle.read(head, 0, head.length, 0);
  const parsed = readExportHeader(head);
  if (!parsed) return 'UNREADABLE';
  if (parsed.keyId !== keyId) return 'KEY_ROTATED';
  const record = parsed.chunk + TAG;
  const last = size - HEADER <= record;
  const first = Buffer.alloc(Math.max(0, Math.min(size - HEADER, record)));
  await handle.read(first, 0, first.length, HEADER);
  if (first.length < TAG) return 'UNREADABLE';
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      nonce(head.subarray(16, HEADER), 0, last),
    );
    decipher.setAAD(head);
    decipher.setAuthTag(first.subarray(first.length - TAG));
    decipher.update(first.subarray(0, first.length - TAG));
    decipher.final();
    return 'OK';
  } catch {
    return 'UNREADABLE';
  }
}

/**
 * The same for a path: MISSING only when it is not there (ENOENT, ENOTDIR); any other error
 * opening it is thrown, never taken as a lost file (review round 2 of #58, should-fix 2).
 */
export async function checkExportFile(
  file: string,
  key: Buffer,
  keyId: string,
): Promise<'OK' | 'KEY_ROTATED' | 'UNREADABLE' | 'MISSING'> {
  let handle: FileHandle;
  try {
    handle = await open(file, 'r');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'MISSING';
    throw error;
  }
  try {
    return await inspectExportFile(handle, key, keyId);
  } finally {
    await handle.close();
  }
}
