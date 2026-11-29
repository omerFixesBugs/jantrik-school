import { randomBytes } from 'node:crypto';
import type { DocumentKind, TenantTx } from '@jantrik/db';

/**
 * Reserve `count` consecutive serials of a kind and year in the issuing transaction (sprint 1 P9a,
 * decision P9-E), like fee receipts: one statement, the counter row locked until the transaction
 * ends, so concurrent issues take turns and a rolled-back issue gives its numbers back (no gap).
 * Returns the first of the block.
 */
export async function reserveSerials(
  tx: TenantTx,
  tenantId: string,
  kind: DocumentKind,
  year: number,
  count: number,
): Promise<number> {
  if (!Number.isInteger(count) || count < 1) throw new Error('reserve at least one serial');
  const [row] = await tx.$queryRaw<{ first: number }[]>`
    INSERT INTO public.document_serial_counters (id, tenant_id, kind, year, next_value, updated_at)
    VALUES (${newDocumentId()}::uuid, ${tenantId}::uuid, ${kind}::public.document_kind,
            ${year}::smallint, ${count + 1}, now())
    ON CONFLICT (tenant_id, kind, year)
    DO UPDATE SET next_value = public.document_serial_counters.next_value + ${count},
                  updated_at = now()
    RETURNING next_value - ${count} AS first`;
  return Number(row!.first);
}

/**
 * A UUIDv7 (RFC 9562: 48-bit Unix milliseconds, version, random): an issued document's id is made
 * before its insert, since its verification code is derived from it (P9-C).
 */
export function newDocumentId(now: number = Date.now()): string {
  const b = randomBytes(16);
  let ms = BigInt(now);
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
