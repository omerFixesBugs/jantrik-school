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
  opts: { modules?: ('ATTENDANCE' | 'FEES' | 'EXAMS' | 'DONATIONS')[] } = {},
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
