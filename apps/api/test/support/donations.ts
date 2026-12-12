import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type {
  DonationFundView,
  DonationFundsResponse,
  DonationReceipt,
  FundDisbursementView,
  FundTransferView,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  testToday,
  type Harness,
} from './harness.js';

/** A madrasa with DONATIONS on, staff of every role, a guardian and two students. */
export interface DonationsSchool {
  tenantId: string;
  today: string;
  studentIds: string[];
  tokens: {
    owner: string;
    admin: string;
    accountant: string;
    teacher: string;
    guardian: string;
  };
  userIds: { owner: string; admin: string; accountant: string };
}

export async function donationsSchool(
  h: Harness,
  opts: { modules?: ('ATTENDANCE' | 'FEES' | 'EXAMS' | 'DONATIONS' | 'ACCOUNTS')[] } = {},
): Promise<DonationsSchool> {
  const tenantId = (await createTenant(h, { modules: opts.modules ?? ['DONATIONS'] })).id;
  const studentIds = await withTenant(h.prisma, tenantId, async (tx) => {
    const ids: string[] = [];
    for (const n of [1, 2]) {
      const s = await tx.student.create({
        data: {
          tenantId,
          studentCode: `DN-${randomUUID().slice(0, 8)}`,
          nameBn: `ছাত্র ${n}`,
          nameEn: `Student ${n}`,
        },
      });
      ids.push(s.id);
    }
    return ids;
  });
  const staff = async (roles: ('OWNER' | 'ADMIN' | 'ACCOUNTANT' | 'TEACHER')[]) => {
    const m = await addMember(h, tenantId, { roles });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const owner = await staff(['OWNER']);
  const admin = await staff(['ADMIN']);
  const accountant = await staff(['ACCOUNTANT']);
  const teacher = await staff(['TEACHER']);
  const guardianPhone = randomPhone();
  await addMember(h, tenantId, { phone: guardianPhone, roles: ['GUARDIAN'] });
  return {
    tenantId,
    today: testToday(h),
    studentIds,
    tokens: {
      owner: owner.token,
      admin: admin.token,
      accountant: accountant.token,
      teacher: teacher.token,
      guardian: (await otpLogin(h, guardianPhone)).accessToken,
    },
    userIds: { owner: owner.userId, admin: admin.userId, accountant: accountant.userId },
  };
}

/**
 * A live donation written straight into the tables, as the API writes it (the fund's counter
 * issues its receipt number in the same transaction), with no request: for fees tests that need
 * one whatever the DONATIONS module says, or one the API would refuse today (a TrxID a fee already
 * uses: data from before fees checked donations, MD-26). Its fund (prefix `TX`) is made once.
 */
export async function insertDonation(
  h: Harness,
  tenantId: string,
  opts: {
    method: 'CASH' | 'BKASH' | 'NAGAD' | 'BANK' | 'OTHER';
    reference: string | null;
    collectedById: string;
    amountPaisa?: number;
  },
): Promise<string> {
  return withTenant(h.prisma, tenantId, async (tx) => {
    const fund =
      (await tx.donationFund.findFirst({ where: { receiptPrefix: 'TX' } })) ??
      (await tx.donationFund.create({
        data: {
          tenantId,
          kind: 'GENERAL',
          nameBn: 'পরীক্ষার তহবিল',
          receiptPrefix: 'TX',
          restricted: false,
          createdById: opts.collectedById,
        },
      }));
    const today = testToday(h);
    const year = Number(today.slice(0, 4));
    const [counter] = await tx.$queryRaw<{ seq: number }[]>`
      INSERT INTO donation_receipt_counters (id, tenant_id, fund_id, year, next_value, updated_at)
      VALUES (gen_random_uuid(), app_current_tenant_id(), ${fund.id}::uuid, ${year}, 2, now())
      ON CONFLICT (tenant_id, fund_id, year)
        DO UPDATE SET next_value = donation_receipt_counters.next_value + 1, updated_at = now()
      RETURNING next_value - 1 AS seq`;
    const row = await tx.donation.create({
      data: {
        tenantId,
        fundId: fund.id,
        amountPaisa: opts.amountPaisa ?? 1_000,
        method: opts.method,
        reference: opts.reference,
        receivedOn: new Date(`${today}T00:00:00Z`),
        receiptYear: year,
        receiptNo: Number(counter!.seq),
        collectedById: opts.collectedById,
        clientRequestId: randomUUID(),
      },
      select: { id: true },
    });
    return row.id;
  });
}

/** A donation voided straight in its table (as the API's void writes it): its TrxID is free. */
export async function voidDonationRow(
  h: Harness,
  tenantId: string,
  donationId: string,
  voidedById: string,
): Promise<void> {
  await withTenant(h.prisma, tenantId, (tx) =>
    tx.donation.update({
      where: { id: donationId },
      data: {
        status: 'VOID',
        voidedAt: new Date(),
        voidedById,
        voidReason: 'ভুল করে লেখা হয়েছিল',
      },
    }),
  );
}

/** Requests as one person, and the usual money writes with fresh request ids. */
export function donationsApi(h: Harness, token: string) {
  const req = {
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object = {}) => http(h).post(path).set(bearer(token)).send(body),
    patch: (path: string, body: object) => http(h).patch(path).set(bearer(token)).send(body),
  };
  return {
    ...req,
    funds: async () =>
      ((await req.get('/donations/funds').expect(200)).body as DonationFundsResponse).funds,
    fund: async (prefix: string): Promise<DonationFundView> => {
      const funds = ((await req.get('/donations/funds').expect(200)).body as DonationFundsResponse)
        .funds;
      const f = funds.find((x) => x.receiptPrefix === prefix);
      if (!f) throw new Error(`no fund ${prefix}`);
      return f;
    },
    donate: async (fundId: string, amountPaisa: number, extra: object = {}, status = 201) =>
      (
        await req
          .post('/donations/receipts', {
            fundId,
            amountPaisa,
            method: 'CASH',
            clientRequestId: randomUUID(),
            ...extra,
          })
          .expect(status)
      ).body as DonationReceipt,
    disburse: async (fundId: string, amountPaisa: number, extra: object = {}, status = 201) =>
      (
        await req
          .post('/donations/disbursements', {
            fundId,
            amountPaisa,
            purpose: 'বই কেনা',
            clientRequestId: randomUUID(),
            ...extra,
          })
          .expect(status)
      ).body as FundDisbursementView,
    transfer: async (fromFundId: string, toFundId: string, amountPaisa: number, status = 201) =>
      (
        await req
          .post('/donations/transfers', {
            fromFundId,
            toFundId,
            amountPaisa,
            reason: 'ভবন নির্মাণে সহায়তা',
            clientRequestId: randomUUID(),
          })
          .expect(status)
      ).body as FundTransferView,
  };
}
