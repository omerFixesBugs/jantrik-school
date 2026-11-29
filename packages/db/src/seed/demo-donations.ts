import { randomUUID } from 'node:crypto';
import { DEFAULT_DONATION_FUNDS, addDays, wallClockToUtc, type IsoDate } from '@jantrik/shared';
import type { DonationMethod } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { DEMO_TZ, seedDay, staffUser, type DemoContext } from './demo-common.js';

const date = (iso: IsoDate) => new Date(`${iso}T00:00:00Z`);

/**
 * The demo madrasa's donations (madrasa pack 2a, docs/donations.md, MD-21): the usual funds plus
 * Qurbani hides (restricted), three donors (one without a phone), ten donations over the last
 * three weeks (one voided, two today), a zakat payment to a student, a lillah payment to the
 * boarding and a general → lillah transfer. Written as the app role in the institute's context,
 * so the database's own rules (no fund below zero, nothing out of a restricted fund) apply; the
 * order below keeps every fund at or above zero.
 */
export async function seedMadrasaDonations(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<{ donations: number; disbursements: number; transfers: number }> {
  const { tenantId } = ctx;
  const owner = staffUser(ctx, '01331000001');
  const accountant = staffUser(ctx, '01331000003');
  const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const today = seedDay(year);
  const at = (offset: number) => addDays(today, offset);

  const funds = new Map<string, string>();
  for (const f of [
    ...DEFAULT_DONATION_FUNDS,
    {
      kind: 'HIDES' as const,
      nameBn: 'কুরবানির চামড়া',
      nameEn: 'Qurbani hides',
      receiptPrefix: 'H',
      restricted: true,
      sortOrder: 4,
    },
  ]) {
    const row = await tx.donationFund.create({
      data: {
        tenantId,
        kind: f.kind,
        nameBn: f.nameBn,
        nameEn: f.nameEn,
        receiptPrefix: f.receiptPrefix,
        restricted: f.restricted,
        sortOrder: f.sortOrder,
        createdById: owner,
      },
    });
    funds.set(f.receiptPrefix, row.id);
  }
  const fund = (prefix: string) => funds.get(prefix)!;

  const donor = async (name: string, phone: string | null, address: string | null) =>
    (
      await tx.donor.create({
        data: { tenantId, name, phone, address, createdById: accountant },
      })
    ).id;
  const karim = await donor('হাজী মোঃ আব্দুল করিম', '+8801731000201', 'চকবাজার, চট্টগ্রাম');
  const rahima = await donor('মোছাঃ রহিমা বেগম', '+8801731000202', null);
  const nurul = await donor('আলহাজ্ব নুরুল ইসলাম', null, 'হাটহাজারী');

  const donate = async (
    offset: number,
    prefix: string,
    donorId: string | null,
    amountPaisa: number,
    collectedById: string,
    method: DonationMethod = 'CASH',
    reference: string | null = null,
  ) => {
    const day = at(offset);
    const receiptYear = Number(day.slice(0, 4));
    // The number comes from the fund's counter in this transaction (the database checks it).
    const [counter] = await tx.$queryRaw<{ seq: number }[]>`
      INSERT INTO public.donation_receipt_counters (id, tenant_id, fund_id, year, next_value, updated_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${fund(prefix)}::uuid, ${receiptYear}, 2, now())
      ON CONFLICT (tenant_id, fund_id, year)
        DO UPDATE SET next_value = donation_receipt_counters.next_value + 1, updated_at = now()
      RETURNING next_value - 1 AS seq`;
    const receiptNo = Number(counter!.seq);
    return (
      await tx.donation.create({
        data: {
          tenantId,
          fundId: fund(prefix),
          donorId,
          amountPaisa,
          method,
          reference,
          receivedOn: date(day),
          receiptYear,
          receiptNo,
          collectedById,
          clientRequestId: randomUUID(),
          createdAt: wallClockToUtc(`${day} 10:30:00`, DEMO_TZ),
        },
      })
    ).id;
  };
  await donate(-20, 'Z', karim, 5_000_000, owner);
  await donate(-18, 'L', rahima, 1_000_000, accountant);
  await donate(-15, 'G', nurul, 250_000, accountant);
  await donate(-12, 'H', null, 1_800_000, accountant);
  await donate(-10, 'Z', rahima, 1_500_000, accountant, 'BKASH', 'BK7Q2M9X1A');
  await donate(-7, 'G', karim, 500_000, owner, 'BANK', 'CHQ-458120');
  await donate(-5, 'L', null, 300_000, accountant);
  const mistaken = await donate(-3, 'G', rahima, 100_000, accountant);
  await donate(0, 'Z', nurul, 200_000, accountant);
  await donate(0, 'L', karim, 150_000, accountant);
  // A donation written into the wrong fund, voided the same day (the receipt says VOID).
  await tx.donation.update({
    where: { id: mistaken },
    data: {
      status: 'VOID',
      voidedAt: wallClockToUtc(`${at(-3)} 16:00:00`, DEMO_TZ),
      voidedById: owner,
      voidReason: 'ভুল তহবিলে লেখা হয়েছিল',
    },
  });

  const student = await tx.student.findFirstOrThrow({ orderBy: { studentCode: 'asc' } });
  const disbursements = [
    {
      offset: -8,
      prefix: 'Z',
      amountPaisa: 1_200_000,
      purpose: 'গরিব শিক্ষার্থীর বই ও খাতা',
      studentId: student.id,
      beneficiaryName: null,
    },
    {
      offset: -4,
      prefix: 'L',
      amountPaisa: 800_000,
      purpose: 'লিল্লাহ বোর্ডিংয়ের খাবার',
      studentId: null,
      beneficiaryName: 'লিল্লাহ বোর্ডিং',
    },
  ];
  for (const d of disbursements) {
    await tx.fundDisbursement.create({
      data: {
        tenantId,
        fundId: fund(d.prefix),
        amountPaisa: d.amountPaisa,
        paidOn: date(at(d.offset)),
        purpose: d.purpose,
        studentId: d.studentId,
        beneficiaryName: d.beneficiaryName,
        recordedById: owner,
        clientRequestId: randomUUID(),
      },
    });
  }
  await tx.fundTransfer.create({
    data: {
      tenantId,
      fromFundId: fund('G'),
      toFundId: fund('L'),
      amountPaisa: 200_000,
      transferredOn: date(at(-2)),
      reason: 'লিল্লাহ বোর্ডিংয়ে সহায়তা',
      recordedById: owner,
      clientRequestId: randomUUID(),
    },
  });
  return { donations: 10, disbursements: disbursements.length, transfers: 1 };
}
