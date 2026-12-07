import { addMonths, type PayrollRunView } from '@jantrik/shared';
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

type StaffRole = 'OWNER' | 'ADMIN' | 'ACCOUNTANT' | 'TEACHER' | 'STAFF';

/** An institute with PAYROLL on: a person of every staff role (each with a profile) and a guardian. */
export interface PayrollSchool {
  tenantId: string;
  today: string;
  /** This month and the two before it (YYYY-MM). */
  month: string;
  prev: string;
  prev2: string;
  tokens: Record<'owner' | 'admin' | 'accountant' | 'teacher' | 'staff' | 'guardian', string>;
  userIds: Record<'owner' | 'admin' | 'accountant' | 'teacher' | 'staff', string>;
}

export async function payrollSchool(
  h: Harness,
  opts: { modules?: ('PAYROLL' | 'ACCOUNTS' | 'ATTENDANCE' | 'DONATIONS')[] } = {},
): Promise<PayrollSchool> {
  const tenantId = (await createTenant(h, { modules: opts.modules ?? ['PAYROLL'] })).id;
  const staff = async (role: StaffRole, name: string) => {
    const m = await addMember(h, tenantId, { roles: [role], name });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const owner = await staff('OWNER', 'Owner Rahman');
  const admin = await staff('ADMIN', 'Admin Karim');
  const accountant = await staff('ACCOUNTANT', 'Accountant Hasan');
  const teacher = await staff('TEACHER', 'Teacher Ali');
  const worker = await staff('STAFF', 'Guard Mia');
  const guardianPhone = randomPhone();
  await addMember(h, tenantId, { phone: guardianPhone, roles: ['GUARDIAN'] });
  const today = testToday(h);
  const month = today.slice(0, 7);
  return {
    tenantId,
    today,
    month,
    prev: addMonths(month, -1),
    prev2: addMonths(month, -2),
    tokens: {
      owner: owner.token,
      admin: admin.token,
      accountant: accountant.token,
      teacher: teacher.token,
      staff: worker.token,
      guardian: (await otpLogin(h, guardianPhone)).accessToken,
    },
    userIds: {
      owner: owner.userId,
      admin: admin.userId,
      accountant: accountant.userId,
      teacher: teacher.userId,
      staff: worker.userId,
    },
  };
}

export function payrollApi(h: Harness, token: string) {
  const req = {
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object = {}) => http(h).post(path).set(bearer(token)).send(body),
    put: (path: string, body: object) => http(h).put(path).set(bearer(token)).send(body),
    patch: (path: string, body: object) => http(h).patch(path).set(bearer(token)).send(body),
    delete: (path: string) => http(h).delete(path).set(bearer(token)),
  };
  return {
    ...req,
    run: async (id: string) =>
      (await req.get(`/payroll/runs/${id}`).expect(200)).body as PayrollRunView,
    /** Approve with the token the screen shows now. */
    approve: async (id: string, status = 200) => {
      const run = (await req.get(`/payroll/runs/${id}`).expect(200)).body as PayrollRunView;
      return (
        await req
          .post(`/payroll/runs/${id}/approve`, { previewToken: run.previewToken ?? '0'.repeat(64) })
          .expect(status)
      ).body as PayrollRunView;
    },
  };
}
