import { randomUUID } from 'node:crypto';
import { addDays, type IsoDate } from '@jantrik/shared';
import type { VoucherPurpose, VoucherSide, VoucherType } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { seedDay, staffUser, type DemoContext } from './demo-common.js';

const date = (iso: IsoDate) => new Date(`${iso}T00:00:00Z`);

type Line = [account: string, fund: string, side: VoucherSide, amountPaisa: number];

/**
 * The demo madrasa's books (build program item 3, docs/accounts.md): started on the first day of
 * the year, with opening balances (cash, bank and payables in the General fund, cash in the zakat
 * fund), then an event's income, the bazar, an electricity bill, help paid from zakat, cash to the
 * bank and salaries owed. Nothing here is a fee or a donation (3b posts those from their own
 * modules). Written as the app role in the institute's context, so the database's own rules
 * (balance per fund, numbers from the counter, no fund below zero at commit) apply.
 */
export async function seedMadrasaAccounts(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<{ vouchers: number }> {
  const { tenantId } = ctx;
  const owner = staffUser(ctx, '01331000001');
  const accountant = staffUser(ctx, '01331000003');
  const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const start = year.startDate.toISOString().slice(0, 10);
  const today = seedDay(year);
  // Never before the books' start (a suite run as if it were 1 January).
  const at = (offset: number) => {
    const d = addDays(today, offset);
    return d < start ? start : d;
  };

  await tx.accountsSettings.create({
    data: { tenantId, booksStartDate: date(start), updatedById: owner },
  });
  const accounts = new Map(
    (await tx.account.findMany({ where: { systemKey: { not: null } } })).map((a) => [
      a.systemKey!,
      a.id,
    ]),
  );
  const acc = (key: string) => {
    const id = accounts.get(key);
    if (!id) throw new Error(`Demo seed: no ${key} account`);
    return id;
  };
  const general = (await tx.accountFund.findFirstOrThrow({ where: { isGeneral: true } })).id;
  const zakat = (
    await tx.accountFund.create({
      data: {
        tenantId,
        nameBn: 'যাকাত তহবিল',
        nameEn: 'Zakat fund',
        restricted: true,
        sortOrder: 1,
      },
    })
  ).id;

  let count = 0;
  const voucher = async (
    type: VoucherType,
    day: IsoDate,
    narration: string,
    lines: Line[],
    opts: { purpose?: VoucherPurpose; by?: string } = {},
  ) => {
    const y = Number(day.slice(0, 4));
    const [counter] = await tx.$queryRaw<{ seq: number }[]>`
      INSERT INTO voucher_counters (id, tenant_id, type, year, next_value, updated_at)
      VALUES (gen_random_uuid(), app_current_tenant_id(), ${type}::voucher_type, ${y}, 2, now())
      ON CONFLICT (tenant_id, type, year)
        DO UPDATE SET next_value = voucher_counters.next_value + 1, updated_at = now()
      RETURNING next_value - 1 AS seq`;
    const v = await tx.voucher.create({
      data: {
        tenantId,
        type,
        purpose: opts.purpose ?? 'ORDINARY',
        year: y,
        number: Number(counter!.seq),
        voucherDate: date(day),
        narration,
        clientRequestId: randomUUID(),
        createdById: opts.by ?? accountant,
      },
      select: { id: true },
    });
    await tx.voucherLine.createMany({
      data: lines.map(([accountId, fundId, side, amountPaisa], i) => ({
        tenantId,
        voucherId: v.id,
        lineNo: i + 1,
        accountId,
        fundId,
        side,
        amountPaisa,
      })),
    });
    count += 1;
  };

  await voucher(
    'JOURNAL',
    start,
    'প্রারম্ভিক স্থিতি (Opening balances)',
    [
      [acc('CASH'), general, 'DEBIT', 2_500_000],
      [acc('BANK'), general, 'DEBIT', 15_000_000],
      [acc('PAYABLES'), general, 'CREDIT', 500_000],
      [acc('CASH'), zakat, 'DEBIT', 4_000_000],
      [acc('OPENING_BALANCE'), general, 'CREDIT', 17_000_000],
      [acc('OPENING_BALANCE'), zakat, 'CREDIT', 4_000_000],
    ],
    { purpose: 'OPENING', by: owner },
  );
  await voucher('RECEIPT', at(-12), 'বার্ষিক মাহফিলের আয়', [
    [acc('CASH'), general, 'DEBIT', 1_250_000],
    [acc('EVENT_INCOME'), general, 'CREDIT', 1_250_000],
  ]);
  await voucher('PAYMENT', at(-7), 'বোর্ডিংয়ের সাপ্তাহিক বাজার', [
    [acc('FOOD'), general, 'DEBIT', 860_000],
    [acc('CASH'), general, 'CREDIT', 860_000],
  ]);
  await voucher('PAYMENT', at(-5), 'বিদ্যুৎ বিল', [
    [acc('UTILITIES'), general, 'DEBIT', 320_000],
    [acc('BANK'), general, 'CREDIT', 320_000],
  ]);
  await voucher('PAYMENT', at(-4), 'দরিদ্র ছাত্রের চিকিৎসায় সাহায্য', [
    [acc('HELP_PAID'), zakat, 'DEBIT', 500_000],
    [acc('CASH'), zakat, 'CREDIT', 500_000],
  ]);
  await voucher('CONTRA', at(-3), 'নগদ টাকা ব্যাংকে জমা', [
    [acc('BANK'), general, 'DEBIT', 1_000_000],
    [acc('CASH'), general, 'CREDIT', 1_000_000],
  ]);
  await voucher('JOURNAL', at(-1), 'শিক্ষকদের বকেয়া বেতন', [
    [acc('SALARY'), general, 'DEBIT', 2_500_000],
    [acc('PAYABLES'), general, 'CREDIT', 2_500_000],
  ]);
  return { vouchers: count };
}
