import { randomUUID } from 'node:crypto';
import {
  addDays,
  dateFromDb,
  dateToDb,
  dueBalance,
  duesAdmissionDate,
  formatGatewayAmount,
  localDateOf,
  methodFromInstrument,
  newTranId,
  ONLINE_INTENT_MINUTES,
  ONLINE_MIN_PAISA,
  parseGatewayAmount,
  planStudentDues,
  signalFields,
  todayIn,
  wallClockToUtc,
  type IsoDate,
  type PaymentReviewReason,
  type SignalField,
} from '@jantrik/shared';
import type { Prisma } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { DEMO_TZ, dhakaAt, later, seedDay, type DemoContext } from './demo-common.js';

// Online payments waiting for a person (sprint 1 P7b, docs/payments.md → The review queue), written
// as checkout, the init job, the signal function, confirm/settle and reconciliation write them.
// Every gateway reference is made up and says so (DEMO-…, and "DEMSEED" in our tran_id); nothing
// here asks SSLCommerz, queues a job or writes an SMS.

type Due = Prisma.FeeDueGetPayload<object>;
type Fields = Partial<Record<SignalField, string>>;

/** What a due owes on a day (FeeCollectionService.owedOn: the shared rule on the row). */
function owedOn(d: Due, day: IsoDate) {
  return dueBalance(
    {
      status: d.status,
      amountPaisa: d.amountPaisa,
      concessionPaisa: d.concessionPaisa,
      paidPrincipalPaisa: d.paidPrincipalPaisa,
      paidFinePaisa: d.paidFinePaisa,
      principalClearedOn: d.principalClearedOn ? dateFromDb(d.principalClearedOn) : null,
      dueDate: dateFromDb(d.dueDate),
      fine: { type: d.fineType, amountPaisa: d.fineAmountPaisa, capPaisa: d.fineCapPaisa },
      fineWaivedPaisa: d.fineWaivedPaisa,
      fineWaivedAll: d.fineWaivedAll,
    },
    day,
  );
}

/**
 * These students' dues as of today, as FeeDuesService.ensureForStudents generates them when a
 * ledger is first opened (the shared plan, ON CONFLICT DO NOTHING): the payments below need rows
 * to name. Everyone else's dues still appear when first viewed, as for any demo student.
 */
async function ensureDues(tx: TenantTx, tenantId: string, studentIds: string[]): Promise<void> {
  const [tenant, settings, year] = await Promise.all([
    tx.tenant.findFirstOrThrow({ select: { timezone: true } }),
    tx.feeSettings.findFirstOrThrow(),
    tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } }),
  ]);
  if (!settings.duesFrom) return;
  const [heads, terms, amounts, students, concessions] = await Promise.all([
    tx.feeHead.findMany({ orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }] }),
    tx.feeTerm.findMany({ where: { academicYearId: year.id } }),
    tx.feeAmount.findMany({
      where: { academicYearId: year.id },
      select: { feeHeadId: true, classLevelId: true, studyGroupId: true, amountPaisa: true },
    }),
    tx.student.findMany({
      where: {
        id: { in: studentIds },
        deletedAt: null,
        status: 'ACTIVE',
        enrolments: { some: { academicYearId: year.id } },
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        createdAt: true,
        admissionDateForDues: true,
        enrolments: {
          where: { academicYearId: year.id },
          select: { classLevelId: true, studyGroupId: true },
        },
      },
    }),
    tx.feeConcession.findMany({
      where: { studentId: { in: studentIds }, academicYearId: year.id },
    }),
  ]);
  const yearPlan = {
    id: year.id,
    startDate: dateFromDb(year.startDate),
    endDate: dateFromDb(year.endDate),
  };
  const rows = students.flatMap((s) =>
    planStudentDues({
      asOf: todayIn(tenant.timezone),
      upTo: null,
      duesFrom: dateFromDb(settings.duesFrom!),
      sibling:
        settings.siblingDiscountType && settings.siblingDiscountValue !== null
          ? {
              type: settings.siblingDiscountType,
              value: settings.siblingDiscountValue,
              fromChild: settings.siblingFromChild,
            }
          : null,
      year: yearPlan,
      heads: heads.map((h) => ({
        id: h.id,
        frequency: h.frequency,
        dueDay: h.dueDay,
        dueOffsetDays: h.dueOffsetDays,
        oneTimeFrom: h.oneTimeFrom ? dateFromDb(h.oneTimeFrom) : null,
        siblingEligible: h.siblingEligible,
        isActive: h.isActive,
        fine: { type: h.fineType, amountPaisa: h.fineAmountPaisa, capPaisa: h.fineCapPaisa },
      })),
      terms: terms.map((t) => ({
        id: t.id,
        opensOn: dateFromDb(t.opensOn),
        dueDate: dateFromDb(t.dueDate),
      })),
      amounts,
      student: {
        id: s.id,
        admittedOn: duesAdmissionDate({
          createdOn: todayIn(tenant.timezone, s.createdAt),
          admissionDateForDues: s.admissionDateForDues ? dateFromDb(s.admissionDateForDues) : null,
          yearStart: yearPlan.startDate,
        }),
        classLevelId: s.enrolments[0]!.classLevelId,
        studyGroupId: s.enrolments[0]!.studyGroupId,
        // The demo's siblings are only suggested, never a confirmed family.
        siblingRank: null,
      },
      concessions: concessions
        .filter((c) => c.studentId === s.id)
        .map((c) => ({
          id: c.id,
          feeHeadId: c.feeHeadId,
          type: c.type,
          value: c.value,
          validFrom: dateFromDb(c.validFrom),
          endedOn: c.endedOn ? dateFromDb(c.endedOn) : null,
        })),
    }).map(
      (d) =>
        ({
          tenantId,
          studentId: s.id,
          feeHeadId: d.feeHeadId,
          academicYearId: year.id,
          periodKey: d.periodKey,
          feeTermId: d.termId,
          periodStart: dateToDb(d.periodStart),
          dueDate: dateToDb(d.dueDate),
          amountPaisa: d.amountPaisa,
          concessionPaisa: d.concessionPaisa,
          concessionSource: d.concessionSource,
          concessionId: d.concessionId,
          fineType: d.fine.type,
          fineAmountPaisa: d.fine.amountPaisa,
          fineCapPaisa: d.fine.capPaisa,
        }) satisfies Prisma.FeeDueCreateManyInput,
    ),
  );
  if (rows.length > 0) await tx.feeDue.createMany({ data: rows, skipDuplicates: true });
}

/** Ours, as `newTranId` makes it at that time, with "DEMSEED" and a number for the random part. */
const demoTranId = (at: Date, n: number) =>
  `${newTranId(at).slice(0, 12)}DEMSEED${String(n).padStart(9, '0')}`;

/** SSLCommerz's `tran_date`: a Dhaka wall clock. */
function tranDate(at: Date): string {
  const day = localDateOf(at, DEMO_TZ);
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: DEMO_TZ,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(at);
  return `${day} ${clock}`;
}

/** What SSLCommerz's validation reported for a payment (the whitelisted fields). */
function validation(o: {
  at: Date;
  amountPaisa: number;
  storeShare: number;
  bankTranId: string;
  cardType: string;
  cardBrand: string;
  risky: boolean;
}): Fields {
  const amount = formatGatewayAmount(o.amountPaisa);
  return signalFields({
    status: 'VALID',
    tran_date: tranDate(o.at),
    amount,
    store_amount: formatGatewayAmount(o.amountPaisa - Math.round(o.amountPaisa * o.storeShare)),
    currency: 'BDT',
    currency_type: 'BDT',
    currency_amount: amount,
    bank_tran_id: o.bankTranId,
    card_type: o.cardType,
    card_brand: o.cardBrand,
    risk_level: o.risky ? '1' : '0',
    risk_title: o.risky ? 'Not Safe' : 'Safe',
  });
}

/** A return or an IPN, through the one function the public routes use (P7a-B). */
async function signal(
  tx: TenantTx,
  s: {
    slug: string;
    kind: 'RETURN' | 'IPN';
    tranId: string;
    outcome: 'SUCCESS' | 'FAIL' | 'CANCEL' | null;
    valId: string | null;
    fields: Fields;
    at: Date;
  },
): Promise<void> {
  const [row] = await tx.$queryRaw<{ result: string }[]>`
    SELECT result FROM public.payment_signal_record(
      ${s.slug}::text, ${s.kind}::text, ${s.tranId}::text, ${s.outcome}::text, ${s.valId}::text,
      ${JSON.stringify(s.fields)}::jsonb, true, ${s.at}::timestamptz)`;
  if (row?.result !== 'RECORDED') throw new Error(`Demo seed: signal ${row?.result ?? 'lost'}`);
}

interface Checkout {
  n: number;
  code: string;
  /** How many of the oldest tuition months it pays. */
  months: number;
  /** The checkout's day (before the seed date) and Dhaka time. */
  daysBefore: number;
  time: string;
  cardType: string;
  cardBrand: string;
  /** SSLCommerz's share of the money (its charge). */
  storeShare: number;
  kind: 'HIGH_RISK' | 'AMOUNT_MISMATCH' | 'LATE_SUCCESS';
}

const CHECKOUTS: Checkout[] = [
  {
    // Paid by card in full; SSLCommerz calls it risky (risk_level 1): apply after checking.
    n: 1,
    code: 'SHS-2026-0109',
    months: 1,
    daysBefore: 3,
    time: '20:42',
    cardType: 'VISA-Dutch Bangla',
    cardBrand: 'VISA',
    storeShare: 0.025,
    kind: 'HIGH_RISK',
  },
  {
    // Two months by bKash, but ৳100 less than asked reached the store.
    n: 2,
    code: 'SHS-2026-0108',
    months: 2,
    daysBefore: 2,
    time: '09:15',
    cardType: 'BKASH-BKash',
    cardBrand: 'MOBILEBANKING',
    storeShare: 0.015,
    kind: 'AMOUNT_MISMATCH',
  },
  {
    // Cancelled on the gateway (the payment closed), then paid on the same page minutes later.
    n: 3,
    code: 'SHS-2026-0110',
    months: 1,
    daysBefore: 4,
    time: '21:05',
    cardType: 'NAGAD-Nagad',
    cardBrand: 'MOBILEBANKING',
    storeShare: 0.015,
    kind: 'LATE_SUCCESS',
  },
];

/**
 * Shapla's SSLCommerz account (sandbox, never set up: no credentials, off) and three online
 * payments in the review queue, one per reason a person must decide: a risky card payment, an
 * amount that does not match, and money after the payment had closed. Plus one money item: an IPN
 * for a payment of the store that no checkout of ours made (UNMATCHED). Children of Class 6 ক the
 * end-to-end suite never pays for (rolls 8 to 10); their guardians are the payers.
 */
export async function seedDemoOnlinePayments(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<{ intents: number; items: number }> {
  const { tenantId } = ctx;
  const [tenant, year] = await Promise.all([
    tx.tenant.findFirstOrThrow({ select: { slug: true } }),
    tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } }),
  ]);
  const day = seedDay(year);
  // The owner saves the store ID and password on the settings page (write-only): none here.
  const account = await tx.paymentGatewayAccount.create({
    data: { tenantId, provider: 'SSLCOMMERZ' },
    select: { id: true },
  });
  const tuition = await tx.feeHead.findFirstOrThrow({ where: { kind: 'TUITION' } });
  const students = await tx.student.findMany({
    where: { studentCode: { in: CHECKOUTS.map((c) => c.code) } },
    select: {
      id: true,
      studentCode: true,
      guardians: { where: { isPrimary: true }, select: { guardian: { select: { userId: true } } } },
    },
  });
  await ensureDues(
    tx,
    tenantId,
    students.map((s) => s.id),
  );

  let intents = 0;
  for (const c of CHECKOUTS) {
    const student = students.find((s) => s.studentCode === c.code);
    const payer = student?.guardians[0]?.guardian.userId;
    if (!student || !payer) throw new Error(`Demo seed: no guardian login for ${c.code}`);
    const createdAt = dhakaAt(addDays(day, -c.daysBefore), c.time);
    const pricedOn = localDateOf(createdAt, DEMO_TZ);
    // The oldest tuition months owed on the checkout day, in full (S22).
    const dues = (
      await tx.feeDue.findMany({
        where: {
          studentId: student.id,
          feeHeadId: tuition.id,
          status: 'OPEN',
          periodStart: { lte: dateToDb(pricedOn) },
        },
        orderBy: { dueDate: 'asc' },
      })
    )
      .map((row) => ({ row, owed: owedOn(row, pricedOn) }))
      .filter((d) => d.owed.total > 0)
      .slice(0, c.months);
    const amountPaisa = dues.reduce((sum, d) => sum + d.owed.total, 0);
    if (dues.length === 0 || amountPaisa < ONLINE_MIN_PAISA) continue;

    const tranId = demoTranId(createdAt, c.n);
    const intent = await tx.paymentIntent.create({
      data: {
        tenantId,
        accountId: account.id,
        studentId: student.id,
        payerUserId: payer,
        amountPaisa,
        pricedOn: dateToDb(pricedOn),
        tranId,
        clientRequestId: randomUUID(),
        expiresAt: later(createdAt, ONLINE_INTENT_MINUTES),
        createdAt,
      },
      select: { id: true },
    });
    await tx.paymentIntentDue.createMany({
      data: dues.map(({ row, owed }) => ({
        tenantId,
        intentId: intent.id,
        studentId: student.id,
        dueId: row.id,
        plannedPrincipalPaisa: owed.principal,
        plannedFinePaisa: owed.fine,
      })),
    });
    const event = (e: {
      kind: 'INIT' | 'VALIDATE' | 'QUERY';
      outcome: string;
      at: Date;
      valId?: string;
      fields?: Fields;
    }) =>
      tx.paymentGatewayEvent.create({
        data: {
          tenantId,
          intentId: intent.id,
          kind: e.kind,
          outcome: e.outcome,
          tranId,
          valId: e.valId ?? null,
          fields: e.fields ?? {},
          receivedAt: e.at,
        },
        select: { id: true },
      });
    const update = (data: Prisma.PaymentIntentUncheckedUpdateInput) =>
      tx.paymentIntent.update({ where: { id: intent.id }, data, select: { id: true } });

    // The checkout-init job: the gateway session (a made-up one: no gateway is asked).
    const session = `DEMO-SESSION-${String(c.n).padStart(4, '0')}`;
    await event({ kind: 'INIT', outcome: 'OK', at: later(createdAt, 0, 3) });
    await update({
      status: 'REDIRECTED',
      sessionRef: session,
      checkoutUrl: `https://sandbox.sslcommerz.com/EasyCheckOut/${session}`,
    });

    let paidAt = later(createdAt, 2);
    const reasons: PaymentReviewReason[] = [];
    if (c.kind === 'LATE_SUCCESS') {
      // Cancelled on the gateway: the payer's return, then confirm's query lists the cancelled
      // attempt and closes the payment (P7a2-x26).
      await signal(tx, {
        slug: tenant.slug,
        kind: 'RETURN',
        tranId,
        outcome: 'CANCEL',
        valId: null,
        fields: signalFields({ status: 'CANCELLED' }),
        at: later(createdAt, 1, 30),
      });
      await event({ kind: 'QUERY', outcome: 'CANCELLED', at: later(createdAt, 1, 35) });
      await update({ status: 'CANCELLED', closedAt: later(createdAt, 1, 35) });
      paidAt = later(createdAt, 12);
      reasons.push('LATE_SUCCESS');
    }
    // SSLCommerz takes the money and sends its IPN from a listed address; confirm validates it.
    const valId = `DEMO-VAL-${String(c.n).padStart(4, '0')}`;
    const validatedPaisa = c.kind === 'AMOUNT_MISMATCH' ? amountPaisa - 10_000 : amountPaisa;
    const fields = validation({
      at: paidAt,
      amountPaisa: validatedPaisa,
      storeShare: c.storeShare,
      bankTranId: `DEMO-BANK-${String(c.n).padStart(4, '0')}`,
      cardType: c.cardType,
      cardBrand: c.cardBrand,
      risky: c.kind === 'HIGH_RISK',
    });
    await signal(tx, {
      slug: tenant.slug,
      kind: 'IPN',
      tranId,
      outcome: null,
      valId,
      fields,
      at: later(paidAt, 0, 5),
    });
    const settledAt = later(paidAt, 0, 10);
    await event({ kind: 'VALIDATE', outcome: 'VALID', at: settledAt, valId, fields });
    if (c.kind === 'AMOUNT_MISMATCH') reasons.push('AMOUNT_MISMATCH');
    if (c.kind === 'HIGH_RISK') reasons.push('HIGH_RISK');
    // settle: the money recorded, never posted (S23); the intent waits for a person.
    await update({
      status: 'NEEDS_REVIEW',
      reviewReasons: { set: reasons },
      reviewSince: settledAt,
      ...(c.kind === 'LATE_SUCCESS' ? {} : { closedAt: settledAt }),
      valId,
      bankTranId: fields.bank_tran_id!,
      instrument: c.cardType,
      method: methodFromInstrument(c.cardType, c.cardBrand),
      validatedAmountPaisa: validatedPaisa,
      storeAmountPaisa: parseGatewayAmount(fields.store_amount),
      validatedCurrency: 'BDT',
      risk: c.kind === 'HIGH_RISK' ? 'HIGH' : 'LOW',
      gatewayPaidAt: wallClockToUtc(fields.tran_date!, DEMO_TZ),
    });
    // Reconciliation's next step asked SSLCommerz by our tran_id: the payment is there.
    const checkedAt = later(createdAt, c.kind === 'LATE_SUCCESS' ? 30 : 5);
    await event({
      kind: 'QUERY',
      outcome: c.kind === 'LATE_SUCCESS' ? 'VALIDATED,CANCELLED' : 'VALIDATED',
      at: checkedAt,
    });
    await update({ lastCheckedAt: checkedAt, lastCheckOutcome: 'SUCCESS_FOUND' });
    intents += 1;
  }

  // A money item: an IPN for a payment of this store that no checkout of ours made (the store is
  // used elsewhere too); the unmatched check validated it (UNMATCHED). It can only be refunded
  // outside the app, never applied (P7b-H).
  const ipnAt = dhakaAt(addDays(day, -1), '13:20');
  const otherTran = 'DEMO-OTHER-SALE-0001';
  const valId = 'DEMO-VAL-0004';
  const fields = validation({
    at: later(ipnAt, 0, -40),
    amountPaisa: 50_000,
    storeShare: 0.015,
    bankTranId: 'DEMO-BANK-0004',
    cardType: 'BKASH-BKash',
    cardBrand: 'MOBILEBANKING',
    risky: false,
  });
  await signal(tx, {
    slug: tenant.slug,
    kind: 'IPN',
    tranId: otherTran,
    outcome: null,
    valId,
    fields,
    at: ipnAt,
  });
  await tx.paymentGatewayEvent.create({
    data: {
      tenantId,
      intentId: null,
      kind: 'VALIDATE',
      outcome: 'VALID',
      tranId: otherTran,
      valId,
      fields,
      reviewReason: 'UNMATCHED',
      receivedAt: later(ipnAt, 0, 45),
    },
  });
  return { intents, items: 1 };
}
