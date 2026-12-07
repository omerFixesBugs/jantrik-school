import { addMonths, monthOfDate } from '@jantrik/shared';
import { findOrCreateUser, type TenantTx } from '../src/index.js';
import { donate, today, type DonationsInstitute } from './donations-support.js';
import { randomPhone } from './helpers.js';

/**
 * Monthly chanda test support (build program item 6): raw SQL as the API writes it, so the tests
 * exercise the database's own rules (grants, CHECKs, triggers) without the service in front.
 */

/** A month relative to the current one, as the database stores it (the 1st). */
export const month = (offset = 0): string => `${addMonths(monthOfDate(today()), offset)}-01`;

export async function createDonor(tx: TenantTx, s: DonationsInstitute, name = 'হাজী সাহেব') {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donors (id, tenant_id, name, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${name}, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

/** A pledge with its first version (one transaction, as the API makes it). */
export async function createPledge(
  tx: TenantTx,
  s: DonationsInstitute,
  opts: {
    donorId: string;
    fundId: string;
    first: string;
    last?: string | null;
    amountPaisa: number;
    collectorId?: string | null;
  },
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donor_pledges (id, tenant_id, donor_id, fund_id, collector_id, first_month,
                               last_month, client_request_id, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${opts.donorId}::uuid, ${opts.fundId}::uuid,
            ${opts.collectorId ?? null}::uuid, ${opts.first}::date, ${opts.last ?? null}::date,
            gen_random_uuid(), ${s.userId}::uuid, now())
    RETURNING id::text`;
  await addTerm(tx, s, row!.id, 1, opts.first, opts.amountPaisa);
  return row!.id;
}

/** A pledge version from a month on (`null`: paused). */
export async function addTerm(
  tx: TenantTx,
  s: DonationsInstitute,
  pledgeId: string,
  version: number,
  from: string,
  amountPaisa: number | null,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO donor_pledge_terms (id, tenant_id, pledge_id, version, from_month, amount_paisa,
                                    client_request_id, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${pledgeId}::uuid, ${version}, ${from}::date,
            ${amountPaisa}, gen_random_uuid(), ${s.userId}::uuid, now())`;
}

export async function allocate(
  tx: TenantTx,
  s: DonationsInstitute,
  donationId: string,
  pledgeId: string,
  month: string,
  amountPaisa: number,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO donor_pledge_allocations (id, tenant_id, donation_id, pledge_id, month,
                                          amount_paisa, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${donationId}::uuid, ${pledgeId}::uuid,
            ${month}::date, ${amountPaisa}, now())`;
}

/** A chanda donation: the donation, then which months it pays (one transaction). */
export async function payChanda(
  tx: TenantTx,
  s: DonationsInstitute,
  p: { pledgeId: string; donorId: string; fundId: string },
  months: [string, number][],
): Promise<string> {
  const total = months.reduce((sum, [, amount]) => sum + amount, 0);
  const id = await donate(tx, s, p.fundId, total, { donorId: p.donorId });
  for (const [m, amount] of months) await allocate(tx, s, id, p.pledgeId, m, amount);
  return id;
}

/** What live donations paid towards a pledge's month. */
export async function paidOf(tx: TenantTx, pledgeId: string, m: string): Promise<number> {
  const [row] = await tx.$queryRaw<{ paid: bigint }[]>`
    SELECT donor_pledge_month_paid(${pledgeId}::uuid, ${m}::date) AS paid`;
  return Number(row!.paid);
}

export async function amountOf(tx: TenantTx, pledgeId: string, m: string): Promise<number> {
  const [row] = await tx.$queryRaw<{ amount: number }[]>`
    SELECT donor_pledge_month_amount(${pledgeId}::uuid, ${m}::date) AS amount`;
  return Number(row!.amount);
}

/** A named collector (no account). */
export async function namedCollector(tx: TenantTx, s: DonationsInstitute, name = 'আব্দুল করিম') {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donation_collectors (id, tenant_id, name, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${name}, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

/** A staff member (account + staff profile) made a collector. */
export async function staffCollector(tx: TenantTx, s: DonationsInstitute) {
  const phone = randomPhone();
  const userId = await findOrCreateUser(tx, phone, 'Field Teacher');
  await tx.membership.create({ data: { tenantId: s.tenantId, userId, role: 'TEACHER' } });
  await tx.staffProfile.create({
    data: { tenantId: s.tenantId, userId, name: 'Field Teacher', phone },
  });
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donation_collectors (id, tenant_id, user_id, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${userId}::uuid, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return { collectorId: row!.id, userId };
}

export async function createBook(
  tx: TenantTx,
  s: DonationsInstitute,
  opts: { bookNo: string; first: number; last: number; fundId?: string | null },
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donation_receipt_books (id, tenant_id, book_no, first_leaf, last_leaf, fund_id,
                                        created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${opts.bookNo}, ${opts.first}, ${opts.last},
            ${opts.fundId ?? null}::uuid, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

export async function issueBook(
  tx: TenantTx,
  s: DonationsInstitute,
  bookId: string,
  collectorId: string,
  issuedOn = today(),
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donation_book_issues (id, tenant_id, book_id, collector_id, issued_on,
                                      issued_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${bookId}::uuid, ${collectorId}::uuid,
            ${issuedOn}::date, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

export async function returnBook(
  tx: TenantTx,
  s: DonationsInstitute,
  issueId: string,
  returnedOn = today(),
): Promise<void> {
  await tx.$executeRaw`
    UPDATE donation_book_issues SET returned_on = ${returnedOn}::date,
      returned_by_id = ${s.userId}::uuid, updated_at = now()
    WHERE id = ${issueId}::uuid`;
}

export async function useLeaf(
  tx: TenantTx,
  s: DonationsInstitute,
  bookId: string,
  leafNo: number,
  donationId: string,
  paperDate: string | null = null,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO donation_book_leaves (id, tenant_id, book_id, leaf_no, status, donation_id,
                                      paper_date, recorded_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${bookId}::uuid, ${leafNo}, 'USED',
            ${donationId}::uuid, ${paperDate}::date, ${s.userId}::uuid, now())`;
}

export async function cancelLeaf(
  tx: TenantTx,
  s: DonationsInstitute,
  bookId: string,
  leafNo: number,
  reason: string | null = 'কালি পড়ে নষ্ট',
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO donation_book_leaves (id, tenant_id, book_id, leaf_no, status, reason,
                                      recorded_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${bookId}::uuid, ${leafNo}, 'CANCELLED',
            ${reason}, ${s.userId}::uuid, now())`;
}

/** A request id's record (DC-23): an end (with the pledge's last month), an issue or a return. */
export async function recordRequest(
  tx: TenantTx,
  s: DonationsInstitute,
  r: {
    kind: 'PLEDGE_END' | 'BOOK_ISSUE' | 'BOOK_RETURN';
    pledgeId?: string | null;
    lastMonth?: string | null;
    bookId?: string | null;
    collectorId?: string | null;
    note?: string | null;
  },
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO donation_chanda_requests (id, tenant_id, client_request_id, kind, pledge_id,
                                          last_month, book_id, collector_id, note, created_by_id,
                                          updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, gen_random_uuid(),
            ${r.kind}::donation_chanda_request_kind, ${r.pledgeId ?? null}::uuid,
            ${r.lastMonth ?? null}::date, ${r.bookId ?? null}::uuid, ${r.collectorId ?? null}::uuid,
            ${r.note ?? null}, ${s.userId}::uuid, now())`;
}
