// Issued papers after an exit (proposed, decisions-pending VX-c and VX-f, for the owner's request
// of 6 Dec 2026; docs/exit.md → Not built here, X2b): the purge's required first step. Before the
// purge deletes issued_documents it copies the institute's verification hashes into
// exit_document_codes (the hash and the institute, nothing else), so the public page /v/<code> can
// still say that the institute no longer uses Jantrik instead of "not found" (document_verify).
// Only X2b's purge calls this.

import type { TransactionClient } from '../client.js';

/**
 * Copies one institute's issued_documents hashes into exit_document_codes and returns how many it
 * added. Idempotent (`ON CONFLICT DO NOTHING`): a second run, or one after the register rows are
 * gone (a resumed purge, the re-purge after a restore), adds nothing and keeps what was kept.
 *
 * Run it as the purge runs (decision X-F): the schema owner's login (only it may write the table),
 * inside `withTenant(owner, tenantId, …)`, so RLS keeps every read to that one institute. It
 * refuses any other context (none, or another institute's) and an institute that is not leaving
 * (only read-only `ARCHIVED`, or `DELETED` for the re-purge), so it never keeps a live institute's
 * hashes. Until it has run, the database refuses to delete the institute's register rows (trigger
 * `issued_documents_keep_code_first`), so the purge cannot skip it.
 */
export async function keepExitDocumentCodes(
  tx: TransactionClient,
  tenantId: string,
): Promise<number> {
  const [ctx] = await tx.$queryRaw<{ context: string | null }[]>`
    SELECT (SELECT public.app_current_tenant_id())::text AS context`;
  if (!ctx?.context || ctx.context.toLowerCase() !== tenantId.toLowerCase()) {
    throw new Error("keepExitDocumentCodes: run it in the institute's own signed context");
  }
  // FOR SHARE until the commit: a cancel (which updates this row) cannot slip between the check
  // and the copy; it waits (review round 1 of #73).
  const [institute] = await tx.$queryRaw<{ status: string }[]>`
    SELECT t.status::text AS status FROM public.tenants t
     WHERE t.id = (SELECT public.app_current_tenant_id())
       FOR SHARE`;
  if (institute?.status !== 'ARCHIVED' && institute?.status !== 'DELETED') {
    throw new Error('keepExitDocumentCodes: the institute is not read-only or deleted');
  }
  return tx.$executeRaw`
    INSERT INTO public.exit_document_codes (code_hash, institute_id)
    SELECT d.verify_code_hash, d.tenant_id
      FROM public.issued_documents d
     WHERE d.tenant_id = (SELECT public.app_current_tenant_id())
    ON CONFLICT (code_hash) DO NOTHING`;
}
