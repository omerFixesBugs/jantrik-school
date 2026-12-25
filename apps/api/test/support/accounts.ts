import { randomUUID } from 'node:crypto';
import type { AccountsSetup, VoucherSide, VoucherType, VoucherView } from '@jantrik/shared';
import type { Response } from 'supertest';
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

/** An institute with ACCOUNTS on (or off), staff of every role and a guardian. */
export interface AccountsSchool {
  tenantId: string;
  today: string;
  tokens: {
    owner: string;
    admin: string;
    accountant: string;
    teacher: string;
    guardian: string;
  };
  userIds: { owner: string; admin: string; accountant: string };
}

export async function accountsSchool(
  h: Harness,
  opts: { modules?: ('ACCOUNTS' | 'DONATIONS' | 'FEES')[] } = {},
): Promise<AccountsSchool> {
  const tenantId = (await createTenant(h, { modules: opts.modules ?? ['ACCOUNTS'] })).id;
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

export interface Line {
  accountId: string;
  fundId: string;
  side: VoucherSide;
  amountPaisa: number;
  note?: string;
}

export const dr = (accountId: string, fundId: string, amountPaisa: number): Line => ({
  accountId,
  fundId,
  side: 'DEBIT',
  amountPaisa,
});
export const cr = (accountId: string, fundId: string, amountPaisa: number): Line => ({
  accountId,
  fundId,
  side: 'CREDIT',
  amountPaisa,
});

/** The API as one person, with the books' calls the tests repeat. */
export function accountsApi(h: Harness, token: string) {
  const req = {
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object = {}) => http(h).post(path).set(bearer(token)).send(body),
    patch: (path: string, body: object) => http(h).patch(path).set(bearer(token)).send(body),
    put: (path: string, body: object) => http(h).put(path).set(bearer(token)).send(body),
    delete: (path: string) => http(h).delete(path).set(bearer(token)),
  };
  const setup = async () => (await req.get('/accounts/setup').expect(200)).body as AccountsSetup;
  return {
    ...req,
    setup,
    /**
     * PATCH /accounts/chart/:id from the copy the chart shows now: its `updatedAt` goes with the
     * change (an edit from an older copy is 409 STALE). Answers the response, checked for `status`.
     */
    editAccount: async (id: string, body: object, status = 200): Promise<Response> => {
      const seen = (await setup()).accounts.find((a) => a.id === id)!.updatedAt;
      return req.patch(`/accounts/chart/${id}`, { ...body, updatedAt: seen }).expect(status);
    },
    /**
     * PATCH /accounts/setup from the settings as they are now: their `updatedAt` goes with every
     * write (review round 2 of #170). Answers the response, checked for `status`.
     */
    editSettings: async (body: object, status = 200): Promise<Response> => {
      const seen = (await setup()).settings!.updatedAt;
      return req.patch('/accounts/setup', { ...body, updatedAt: seen }).expect(status);
    },
    voucher: async (
      type: VoucherType,
      date: string,
      lines: Line[],
      opts: { narration?: string; clientRequestId?: string; status?: number } = {},
    ) =>
      (
        await req
          .post('/accounts/vouchers', {
            type,
            date,
            narration: opts.narration ?? 'পরীক্ষার ভাউচার',
            lines,
            clientRequestId: opts.clientRequestId ?? randomUUID(),
          })
          .expect(opts.status ?? 201)
      ).body as VoucherView & { code?: string },
  };
}

/** The ids of the default chart's accounts by system key, and of the funds by Bangla name. */
export function chartIds(setup: AccountsSetup) {
  const acc: Record<string, string> = {};
  for (const a of setup.accounts) if (a.systemKey) acc[a.systemKey] = a.id;
  const group: Record<string, string> = {};
  for (const g of setup.groups) if (g.systemKey) group[g.systemKey] = g.id;
  const fund: Record<string, string> = {};
  for (const f of setup.funds) fund[f.nameBn] = f.id;
  return { acc, group, fund };
}
