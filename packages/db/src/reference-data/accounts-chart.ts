import type { AccountBook, AccountKind } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';

/**
 * The default chart of accounts (build program item 3, docs/accounts.md, decision AC-1): data,
 * the same for every institute type (as the usual donation funds), copied into an institute's own
 * tables when it is provisioned and, for an institute made earlier, when its books are started.
 * The copies are ordinary rows the institute renames, extends and deactivates; the `systemKey`s
 * name the accounts and groups the code needs (the opening balance, fund transfers, the cash
 * account, and 3b's posting defaults). Names are defaults to verify with an accountant.
 */
export interface DefaultAccountGroup {
  systemKey: string;
  nameBn: string;
  nameEn: string;
  kind: AccountKind;
  sortOrder: number;
}

export interface DefaultAccount {
  systemKey: string;
  code: string;
  nameBn: string;
  nameEn: string;
  kind: AccountKind;
  group: string;
  book?: AccountBook;
}

export const DEFAULT_ACCOUNT_GROUPS: readonly DefaultAccountGroup[] = [
  {
    systemKey: 'CASH_BANK',
    nameBn: 'নগদ ও ব্যাংক',
    nameEn: 'Cash and bank',
    kind: 'ASSET',
    sortOrder: 10,
  },
  {
    systemKey: 'ADVANCES',
    nameBn: 'অগ্রিম ও পাওনা',
    nameEn: 'Advances and receivables',
    kind: 'ASSET',
    sortOrder: 20,
  },
  { systemKey: 'PAYABLES', nameBn: 'দেনা', nameEn: 'Payables', kind: 'LIABILITY', sortOrder: 30 },
  {
    systemKey: 'FUNDS',
    nameBn: 'তহবিল ও প্রারম্ভিক স্থিতি',
    nameEn: 'Funds and opening balances',
    kind: 'EQUITY',
    sortOrder: 40,
  },
  {
    systemKey: 'FEES',
    nameBn: 'শিক্ষার্থী ফি',
    nameEn: 'Student fees',
    kind: 'INCOME',
    sortOrder: 50,
  },
  {
    systemKey: 'DONATIONS',
    nameBn: 'দান ও অনুদান',
    nameEn: 'Donations and grants',
    kind: 'INCOME',
    sortOrder: 60,
  },
  {
    systemKey: 'OTHER_INCOME',
    nameBn: 'অন্যান্য আয়',
    nameEn: 'Other income',
    kind: 'INCOME',
    sortOrder: 70,
  },
  {
    systemKey: 'STAFF',
    nameBn: 'বেতন ও ভাতা',
    nameEn: 'Salaries and allowances',
    kind: 'EXPENSE',
    sortOrder: 80,
  },
  {
    systemKey: 'BOARDING',
    nameBn: 'বোর্ডিং ও খাবার',
    nameEn: 'Boarding and food',
    kind: 'EXPENSE',
    sortOrder: 90,
  },
  {
    systemKey: 'RUNNING',
    nameBn: 'পরিচালন ব্যয়',
    nameEn: 'Running costs',
    kind: 'EXPENSE',
    sortOrder: 100,
  },
  {
    systemKey: 'OTHER_EXPENSE',
    nameBn: 'অন্যান্য ব্যয়',
    nameEn: 'Other expenses',
    kind: 'EXPENSE',
    sortOrder: 110,
  },
];

export const DEFAULT_ACCOUNTS: readonly DefaultAccount[] = [
  {
    systemKey: 'CASH',
    code: '1001',
    nameBn: 'হাতে নগদ',
    nameEn: 'Cash in hand',
    kind: 'ASSET',
    group: 'CASH_BANK',
    book: 'CASH',
  },
  {
    systemKey: 'BANK',
    code: '1101',
    nameBn: 'ব্যাংক হিসাব',
    nameEn: 'Bank account',
    kind: 'ASSET',
    group: 'CASH_BANK',
    book: 'BANK',
  },
  {
    systemKey: 'MOBILE',
    code: '1201',
    nameBn: 'মোবাইল ব্যাংকিং (বিকাশ/নগদ)',
    nameEn: 'Mobile money (bKash/Nagad)',
    kind: 'ASSET',
    group: 'CASH_BANK',
    book: 'BANK',
  },
  {
    systemKey: 'STAFF_ADVANCES',
    code: '1301',
    nameBn: 'স্টাফ অগ্রিম',
    nameEn: 'Staff advances',
    kind: 'ASSET',
    group: 'ADVANCES',
  },
  {
    systemKey: 'PAYABLES',
    code: '2001',
    nameBn: 'দেনা (পাওনাদার)',
    nameEn: 'Payables',
    kind: 'LIABILITY',
    group: 'PAYABLES',
  },
  // Payroll (build program item 4c): what the payslips owe until paid. Books started before 4c
  // have none (no backfill): the posting maps screen creates or picks one.
  {
    systemKey: 'SALARIES_PAYABLE',
    code: '2002',
    nameBn: 'প্রদেয় বেতন',
    nameEn: 'Salaries payable',
    kind: 'LIABILITY',
    group: 'PAYABLES',
  },
  {
    systemKey: 'OPENING_BALANCE',
    code: '3001',
    nameBn: 'প্রারম্ভিক স্থিতি',
    nameEn: 'Opening balance',
    kind: 'EQUITY',
    group: 'FUNDS',
  },
  {
    systemKey: 'FUND_TRANSFERS',
    code: '3101',
    nameBn: 'তহবিল স্থানান্তর',
    nameEn: 'Fund transfers',
    kind: 'EQUITY',
    group: 'FUNDS',
  },
  {
    systemKey: 'FEE_INCOME',
    code: '4001',
    nameBn: 'শিক্ষার্থী ফি',
    nameEn: 'Fee income',
    kind: 'INCOME',
    group: 'FEES',
  },
  {
    systemKey: 'FINE_INCOME',
    code: '4002',
    nameBn: 'বিলম্ব জরিমানা',
    nameEn: 'Late fines',
    kind: 'INCOME',
    group: 'FEES',
  },
  {
    systemKey: 'DONATION_GENERAL',
    code: '4101',
    nameBn: 'সাধারণ দান',
    nameEn: 'General donations',
    kind: 'INCOME',
    group: 'DONATIONS',
  },
  {
    systemKey: 'DONATION_ZAKAT',
    code: '4102',
    nameBn: 'যাকাত',
    nameEn: 'Zakat',
    kind: 'INCOME',
    group: 'DONATIONS',
  },
  {
    systemKey: 'DONATION_LILLAH',
    code: '4103',
    nameBn: 'লিল্লাহ',
    nameEn: 'Lillah',
    kind: 'INCOME',
    group: 'DONATIONS',
  },
  {
    systemKey: 'EVENT_INCOME',
    code: '4201',
    nameBn: 'মাহফিল ও অনুষ্ঠান আয়',
    nameEn: 'Event (mahfil) income',
    kind: 'INCOME',
    group: 'OTHER_INCOME',
  },
  {
    systemKey: 'OTHER_INCOME',
    code: '4301',
    nameBn: 'অন্যান্য আয়',
    nameEn: 'Other income',
    kind: 'INCOME',
    group: 'OTHER_INCOME',
  },
  // Payroll (4c): deductions from pay other than advance recoveries.
  {
    systemKey: 'SALARY_DEDUCTIONS',
    code: '4302',
    nameBn: 'বেতন থেকে কর্তন ও জরিমানা',
    nameEn: 'Salary deductions and fines',
    kind: 'INCOME',
    group: 'OTHER_INCOME',
  },
  {
    systemKey: 'SALARY',
    code: '5001',
    nameBn: 'বেতন ও ভাতা',
    nameEn: 'Salaries and allowances',
    kind: 'EXPENSE',
    group: 'STAFF',
  },
  {
    systemKey: 'FOOD',
    code: '5101',
    nameBn: 'খাবার ও বাজার',
    nameEn: 'Food and bazar',
    kind: 'EXPENSE',
    group: 'BOARDING',
  },
  {
    systemKey: 'UTILITIES',
    code: '5201',
    nameBn: 'বিদ্যুৎ, পানি ও গ্যাস',
    nameEn: 'Utilities',
    kind: 'EXPENSE',
    group: 'RUNNING',
  },
  {
    systemKey: 'RENT',
    code: '5202',
    nameBn: 'ভাড়া',
    nameEn: 'Rent',
    kind: 'EXPENSE',
    group: 'RUNNING',
  },
  {
    systemKey: 'REPAIRS',
    code: '5203',
    nameBn: 'মেরামত ও রক্ষণাবেক্ষণ',
    nameEn: 'Repairs and maintenance',
    kind: 'EXPENSE',
    group: 'RUNNING',
  },
  {
    systemKey: 'STATIONERY',
    code: '5204',
    nameBn: 'স্টেশনারি ও ছাপা',
    nameEn: 'Stationery and printing',
    kind: 'EXPENSE',
    group: 'RUNNING',
  },
  {
    // 3b: SSLCommerz's charge on an online fee payment (the validated amount less the store amount).
    systemKey: 'GATEWAY_CHARGES',
    code: '5205',
    nameBn: 'পেমেন্ট গেটওয়ে চার্জ',
    nameEn: 'Payment gateway charges',
    kind: 'EXPENSE',
    group: 'RUNNING',
  },
  {
    systemKey: 'EVENT_EXPENSE',
    code: '5301',
    nameBn: 'মাহফিল ও অনুষ্ঠান ব্যয়',
    nameEn: 'Event (mahfil) expense',
    kind: 'EXPENSE',
    group: 'OTHER_EXPENSE',
  },
  {
    systemKey: 'HELP_PAID',
    code: '5401',
    nameBn: 'সাহায্য প্রদান (যাকাত/লিল্লাহ)',
    nameEn: 'Help paid out (zakat, lillah)',
    kind: 'EXPENSE',
    group: 'OTHER_EXPENSE',
  },
  {
    systemKey: 'OTHER_EXPENSE',
    code: '5901',
    nameBn: 'অন্যান্য ব্যয়',
    nameEn: 'Other expenses',
    kind: 'EXPENSE',
    group: 'OTHER_EXPENSE',
  },
];

export const DEFAULT_GENERAL_FUND = { nameBn: 'সাধারণ তহবিল', nameEn: 'General fund' } as const;

/**
 * Copy the default chart and the General fund into the institute of `tx` (its RLS context),
 * whatever of them is missing: groups and accounts by system key, the fund by "general". Safe to
 * repeat; an account whose code the institute already uses elsewhere is skipped (the institute
 * then has its own account under that code). Returns how many rows it made.
 */
export async function copyDefaultChart(tx: TenantTx, tenantId: string): Promise<number> {
  let made = 0;
  const groups = await tx.accountGroup.findMany({
    where: { systemKey: { not: null } },
    select: { id: true, systemKey: true },
  });
  const groupIds = new Map(groups.map((g) => [g.systemKey!, g.id]));
  for (const g of DEFAULT_ACCOUNT_GROUPS) {
    if (groupIds.has(g.systemKey)) continue;
    const row = await tx.accountGroup.create({
      data: { tenantId, ...g },
      select: { id: true },
    });
    groupIds.set(g.systemKey, row.id);
    made += 1;
  }
  const accounts = await tx.account.findMany({ select: { code: true, systemKey: true } });
  const keys = new Set(accounts.map((a) => a.systemKey));
  const codes = new Set(accounts.map((a) => a.code));
  const missing = DEFAULT_ACCOUNTS.filter((a) => !keys.has(a.systemKey) && !codes.has(a.code));
  if (missing.length > 0) {
    await tx.account.createMany({
      data: missing.map((a) => ({
        tenantId,
        systemKey: a.systemKey,
        code: a.code,
        nameBn: a.nameBn,
        nameEn: a.nameEn,
        kind: a.kind,
        book: a.book ?? null,
        groupId: groupIds.get(a.group) ?? null,
      })),
    });
    made += missing.length;
  }
  const general = await tx.accountFund.findFirst({
    where: { isGeneral: true },
    select: { id: true },
  });
  if (!general) {
    await tx.accountFund.create({ data: { tenantId, ...DEFAULT_GENERAL_FUND, isGeneral: true } });
    made += 1;
  }
  return made;
}
