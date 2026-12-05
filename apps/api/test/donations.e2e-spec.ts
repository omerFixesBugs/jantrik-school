import { randomUUID } from 'node:crypto';
import { createPrismaClient, withTenant } from '@jantrik/db';
import type {
  DonationClosing,
  DonationFundsResponse,
  DonationReceipt,
  DonationReceiptsPage,
  DonorView,
  FundStatement,
} from '@jantrik/shared';
import { DonationTrxIds } from '../src/donations/donation-trx-ids.js';
import { FeeTrxIds } from '../src/fees/fee-trx-ids.js';
import type { Db } from '../src/tenancy/db.service.js';
import { donationsApi, donationsSchool, type DonationsSchool } from './support/donations.js';
import { createHarness, type Harness } from './support/harness.js';

/**
 * Donations (madrasa pack 2a, docs/donations.md): funds, donors, receipts, disbursements,
 * transfers, voids, statements and the closing, through the API. The database's own rules are
 * tested as jantrik_app in packages/db (donations-rls, donations-balance-property).
 */
describe('donations', () => {
  let h: Harness;
  let s: DonationsSchool;
  let admin: ReturnType<typeof donationsApi>;
  let accountant: ReturnType<typeof donationsApi>;
  let zakat: string;
  let lillah: string;
  let general: string;

  const audit = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await donationsSchool(h);
    admin = donationsApi(h, s.tokens.admin);
    accountant = donationsApi(h, s.tokens.accountant);
    const created = (await admin.post('/donations/funds/defaults').expect(201)).body as {
      created: number;
    };
    expect(created.created).toBe(3);
    zakat = (await admin.fund('Z')).id;
    lillah = (await admin.fund('L')).id;
    general = (await admin.fund('G')).id;
  });

  afterAll(async () => {
    await h.close();
  });

  describe('who may', () => {
    it('teachers and guardians have no route; the module off is 403', async () => {
      for (const token of [s.tokens.teacher, s.tokens.guardian]) {
        const api = donationsApi(h, token);
        await api.get('/donations/funds').expect(403);
        await api.post('/donations/receipts', {}).expect(403);
        await api.get('/donations/closing').expect(403);
      }
      const off = await donationsSchool(h, { modules: [] });
      await donationsApi(h, off.tokens.owner).get('/donations/funds').expect(403);
    });

    it('an accountant records and reads, but never sets up, voids, disburses or transfers', async () => {
      await accountant.get('/donations/funds').expect(200);
      await accountant.post('/donations/funds/defaults').expect(403);
      await accountant
        .post('/donations/funds', {
          kind: 'OTHER',
          nameBn: 'x',
          receiptPrefix: 'X',
          restricted: false,
        })
        .expect(403);
      await accountant.patch(`/donations/funds/${general}`, { nameBn: 'y' }).expect(403);
      const r = await accountant.donate(general, 1_000);
      await accountant.post(`/donations/receipts/${r.id}/void`, { reason: 'ভুল' }).expect(403);
      await accountant.disburse(general, 100, {}, 403);
      await accountant.transfer(general, zakat, 100, 403);
    });
  });

  describe('funds', () => {
    it('the usual funds once; zakat and lillah restricted; a custom fund; the restriction never lifted', async () => {
      const again = (await admin.post('/donations/funds/defaults').expect(201)).body as {
        created: number;
      };
      expect(again.created).toBe(0);
      const funds = await admin.funds();
      expect(funds.map((f) => [f.receiptPrefix, f.kind, f.restricted])).toEqual(
        expect.arrayContaining([
          ['Z', 'ZAKAT', true],
          ['L', 'LILLAH', true],
          ['G', 'GENERAL', false],
        ]),
      );
      await admin
        .post('/donations/funds', {
          kind: 'ZAKAT',
          nameBn: 'যাকাত ২',
          receiptPrefix: 'ZB',
          restricted: false,
        })
        .expect(400);
      await admin
        .post('/donations/funds', {
          kind: 'OTHER',
          nameBn: 'অন্য',
          receiptPrefix: 'Z',
          restricted: false,
        })
        .expect(409);
      const hides = (
        await admin
          .post('/donations/funds', {
            kind: 'HIDES',
            nameBn: 'কুরবানির চামড়া',
            nameEn: 'Qurbani hides',
            receiptPrefix: 'h',
            restricted: false,
          })
          .expect(201)
      ).body as { id: string; receiptPrefix: string };
      expect(hides.receiptPrefix).toBe('H');
      await admin.patch(`/donations/funds/${hides.id}`, { restricted: true }).expect(200);
      const lifted = await admin
        .patch(`/donations/funds/${hides.id}`, { restricted: false })
        .expect(422);
      expect(lifted.body.code).toBe('RESTRICTION_PERMANENT');
      await admin.patch(`/donations/funds/${zakat}`, { restricted: false }).expect(422);
      await admin.patch(`/donations/funds/${lillah}`, { restricted: false }).expect(422);
      expect((await audit('donation_fund')).length).toBeGreaterThanOrEqual(5);
    });

    it('a deactivated fund takes nothing new, and keeps its balance', async () => {
      const f = (
        await admin
          .post('/donations/funds', {
            kind: 'OTHER',
            nameBn: 'পুরনো তহবিল',
            receiptPrefix: 'OLD',
            restricted: false,
          })
          .expect(201)
      ).body as { id: string };
      await admin.donate(f.id, 5_000);
      await admin.patch(`/donations/funds/${f.id}`, { isActive: false }).expect(200);
      const refused = await admin
        .post('/donations/receipts', {
          fundId: f.id,
          amountPaisa: 100,
          method: 'CASH',
          clientRequestId: randomUUID(),
        })
        .expect(422);
      expect(refused.body.code).toBe('FUND_INACTIVE');
      expect((await admin.funds()).find((x) => x.id === f.id)).toMatchObject({
        isActive: false,
        balancePaisa: 5_000,
      });
    });
  });

  describe('donors', () => {
    it('an accountant creates and finds donors by name or a whole phone, and sees phones masked', async () => {
      const phone = '01711000555';
      const created = (
        await accountant
          .post('/donations/donors', { name: 'হাজী আব্দুল করিম', phone, address: 'চকবাজার' })
          .expect(201)
      ).body as DonorView;
      expect(created.phone).toBe('017•••••555');
      const byName = (await accountant.get('/donations/donors?q=করিম').expect(200))
        .body as DonorView[];
      expect(byName.map((d) => d.id)).toContain(created.id);
      const byPhone = (await accountant.get(`/donations/donors?q=${phone}`).expect(200))
        .body as DonorView[];
      expect(byPhone.map((d) => d.id)).toEqual([created.id]);
      // A part of a number never searches by phone (it would reveal the hidden digits).
      const part = (await accountant.get('/donations/donors?q=0171100').expect(200))
        .body as DonorView[];
      expect(part).toEqual([]);
      const full = (await admin.get(`/donations/donors?q=${phone}`).expect(200))
        .body as DonorView[];
      expect(full[0]!.phone).toBe('+8801711000555');
      await accountant.patch(`/donations/donors/${created.id}`, { note: 'x' }).expect(403);
      const edited = (
        await admin.patch(`/donations/donors/${created.id}`, { note: 'প্রতি রমজানে' }).expect(200)
      ).body as DonorView;
      expect(edited.note).toBe('প্রতি রমজানে');
      expect((await audit('donor')).map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
    });

    // Review round 1 of #54 (should-fix 3, MD-25): an accountant sees a donor's name and a masked
    // phone only; the address and the note (a home address, "do not publish my name") are for
    // OWNER/ADMIN.
    it('an accountant never sees the address or note of a donor; an owner or admin does', async () => {
      const made = (
        await admin
          .post('/donations/donors', {
            name: 'গোপন দাতা সাহেব',
            phone: '01711000666',
            address: 'বাড়ি ১২, রোড ৫, ধানমন্ডি',
            note: 'নাম প্রকাশ করবেন না',
          })
          .expect(201)
      ).body as DonorView;
      expect(made).toMatchObject({
        address: 'বাড়ি ১২, রোড ৫, ধানমন্ডি',
        note: 'নাম প্রকাশ করবেন না',
      });
      const seen = (await accountant.get('/donations/donors?q=গোপন').expect(200))
        .body as DonorView[];
      expect(seen).toEqual([
        expect.objectContaining({ id: made.id, phone: '017•••••666', address: null, note: null }),
      ]);
      const all = (await accountant.get('/donations/donors').expect(200)).body as DonorView[];
      const listed = all.find((d) => d.id === made.id);
      expect(listed).toMatchObject({ address: null, note: null });
      const own = (
        await accountant
          .post('/donations/donors', {
            name: 'আরেক দাতা',
            address: 'গ্রাম ছোট হাট',
            note: 'প্রতি মাসে',
          })
          .expect(201)
      ).body as DonorView;
      expect(own).toMatchObject({ address: null, note: null });
      const full = (await admin.get('/donations/donors?q=গোপন').expect(200)).body as DonorView[];
      expect(full[0]).toMatchObject({
        address: 'বাড়ি ১২, রোড ৫, ধানমন্ডি',
        note: 'নাম প্রকাশ করবেন না',
      });
    });
  });

  describe('donations and receipts', () => {
    it('a zakat donation from a new donor: a numbered receipt per fund, no phone on it', async () => {
      const r = await accountant.donate(zakat, 250_000, {
        newDonor: { name: 'মোঃ রফিক', phone: '01811000777' },
        note: 'রমজানের যাকাত',
      });
      const year = s.today.slice(0, 4);
      expect(r.receiptNumber).toMatch(new RegExp(`^Z-${year}-\\d{6}$`));
      expect(r).toMatchObject({
        status: 'ACTIVE',
        amountPaisa: 250_000,
        method: 'CASH',
        receivedOn: s.today,
        fund: { id: zakat, kind: 'ZAKAT', restricted: true },
        donor: { name: 'মোঃ রফিক' },
        collectedBy: { id: s.userIds.accountant },
      });
      expect(JSON.stringify(r)).not.toContain('811000777');
      const fetched = (await accountant.get(`/donations/receipts/${r.id}`).expect(200))
        .body as DonationReceipt;
      expect(fetched.receiptNumber).toBe(r.receiptNumber);
      const other = await donationsSchool(h);
      await donationsApi(h, other.tokens.admin).get(`/donations/receipts/${r.id}`).expect(404);
    });

    it('a retry returns the same receipt; the same id with other details is refused', async () => {
      const clientRequestId = randomUUID();
      const body = { fundId: general, amountPaisa: 7_000, method: 'CASH', clientRequestId };
      const first = (await accountant.post('/donations/receipts', body).expect(201))
        .body as DonationReceipt;
      const auditBefore = (await audit('donation')).length;
      const again = (await accountant.post('/donations/receipts', body).expect(201))
        .body as DonationReceipt;
      expect(again).toMatchObject({
        id: first.id,
        receiptNumber: first.receiptNumber,
        replayed: true,
      });
      expect((await audit('donation')).length).toBe(auditBefore);
      const other = await accountant
        .post('/donations/receipts', { ...body, amountPaisa: 7_001 })
        .expect(422);
      expect(other.body.code).toBe('IDEMPOTENCY_MISMATCH');
    });

    it('bKash needs its TrxID, counted once among live donations; cash has none', async () => {
      await accountant.donate(general, 100, { method: 'BKASH' }, 400);
      await accountant.donate(general, 100, { method: 'CASH', reference: 'ABC123' }, 400);
      const first = await accountant.donate(general, 100, {
        method: 'BKASH',
        reference: 'bk 99 88 77 x',
      });
      expect(first.reference).toBe('BK998877X');
      const dup = await accountant
        .post('/donations/receipts', {
          fundId: zakat,
          amountPaisa: 100,
          method: 'BKASH',
          reference: 'BK998877X',
          clientRequestId: randomUUID(),
        })
        .expect(409);
      expect(dup.body.code).toBe('TRX_USED');
    });

    it('receipt numbers stay gap-free per fund with donations at once and some rolled back', async () => {
      const fresh = (
        await admin
          .post('/donations/funds', {
            kind: 'SADAQAH',
            nameBn: 'সদকা',
            receiptPrefix: 'S',
            restricted: false,
          })
          .expect(201)
      ).body as { id: string };
      const results = await Promise.all([
        ...Array.from({ length: 30 }, () =>
          accountant.post('/donations/receipts', {
            fundId: fresh.id,
            amountPaisa: 100,
            method: 'CASH',
            clientRequestId: randomUUID(),
          }),
        ),
        ...Array.from({ length: 5 }, () =>
          accountant.post('/test/donations-record-then-fail', {
            fundId: fresh.id,
            amountPaisa: 100,
            method: 'CASH',
            clientRequestId: randomUUID(),
          }),
        ),
      ]);
      expect(results.slice(0, 30).map((r) => r.status)).toEqual(Array(30).fill(201));
      expect(results.slice(30).map((r) => r.status)).toEqual(Array(5).fill(400));
      const numbers = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.donation.findMany({ where: { fundId: fresh.id }, select: { receiptNo: true } }),
      );
      const sorted = numbers.map((n) => n.receiptNo).sort((a, b) => a - b);
      expect(sorted).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    });

    it('a void is final and needs an owner or admin; the day lists it', async () => {
      const r = await accountant.donate(general, 3_000);
      const voided = (
        await admin
          .post(`/donations/receipts/${r.id}/void`, { reason: 'ভুল তহবিলে লেখা' })
          .expect(200)
      ).body as DonationReceipt;
      expect(voided).toMatchObject({ status: 'VOID', void: { reason: 'ভুল তহবিলে লেখা' } });
      const again = await admin
        .post(`/donations/receipts/${r.id}/void`, { reason: 'আবার' })
        .expect(409);
      expect(again.body.code).toBe('ALREADY_VOID');
      const day = (
        await accountant.get(`/donations/receipts?date=${s.today}&pageSize=100`).expect(200)
      ).body as DonationReceiptsPage;
      expect(day.items.find((d) => d.id === r.id)).toMatchObject({ status: 'VOID' });
      const rows = await audit('donation');
      expect(rows.filter((a) => a.entityId === r.id).map((a) => a.action)).toEqual([
        'CREATE',
        'UPDATE',
      ]);
    });
  });

  describe('disbursements, transfers and balances', () => {
    let fund: { zakat: string; lillah: string; general: string };
    let api: ReturnType<typeof donationsApi>;
    let t: DonationsSchool;

    beforeAll(async () => {
      t = await donationsSchool(h);
      api = donationsApi(h, t.tokens.owner);
      await api.post('/donations/funds/defaults').expect(201);
      fund = {
        zakat: (await api.fund('Z')).id,
        lillah: (await api.fund('L')).id,
        general: (await api.fund('G')).id,
      };
      await api.donate(fund.zakat, 100_000);
      await api.donate(fund.lillah, 50_000);
      await api.donate(fund.general, 80_000);
    });

    it('zakat pays only a named beneficiary, never more than it holds', async () => {
      const none = await api.post('/donations/disbursements', {
        fundId: fund.zakat,
        amountPaisa: 1_000,
        purpose: 'বই',
        clientRequestId: randomUUID(),
      });
      expect([none.status, none.body.code]).toEqual([422, 'BENEFICIARY_REQUIRED']);
      const paid = await api.disburse(fund.zakat, 30_000, { studentId: t.studentIds[0] });
      expect(paid.beneficiary).toMatchObject({ studentId: t.studentIds[0], name: 'ছাত্র 1' });
      await api.disburse(fund.zakat, 10_000, { beneficiaryName: 'বিধবা রহিমা খাতুন' });
      const over = await api.post('/donations/disbursements', {
        fundId: fund.zakat,
        amountPaisa: 60_001,
        purpose: 'বেশি',
        beneficiaryName: 'x',
        clientRequestId: randomUUID(),
      });
      expect([over.status, over.body.code]).toEqual([409, 'FUND_BALANCE_LOW']);
      // Another institute's student is not a beneficiary here.
      await api.disburse(fund.zakat, 100, { studentId: s.studentIds[0] }, 404);
      // The general fund may spend without a beneficiary.
      await api.disburse(fund.general, 5_000);
      expect((await api.fund('Z')).balancePaisa).toBe(60_000);
    });

    it('never out of zakat or lillah; into them allowed; voids keep every fund at or above zero', async () => {
      const out = await api.post('/donations/transfers', {
        fromFundId: fund.zakat,
        toFundId: fund.general,
        amountPaisa: 100,
        reason: 'ভুল করে',
        clientRequestId: randomUUID(),
      });
      expect([out.status, out.body.code]).toEqual([422, 'FUND_RESTRICTED']);
      await api.transfer(fund.lillah, fund.zakat, 100, 422);
      const moved = await api.transfer(fund.general, fund.lillah, 20_000);
      expect(moved).toMatchObject({ from: { id: fund.general }, to: { id: fund.lillah } });
      // Lillah spends what came in, so the transfer can no longer be voided.
      await api.disburse(fund.lillah, 65_000, { beneficiaryName: 'লিল্লাহ বোর্ডিং' });
      const undo = await api.post(`/donations/transfers/${moved.id}/void`, {
        reason: 'ভুল স্থানান্তর',
      });
      expect([undo.status, undo.body.code]).toEqual([409, 'FUND_BALANCE_LOW']);
      // A donation already spent cannot be voided either.
      const gift = await api.donate(fund.lillah, 1_000);
      await api.disburse(fund.lillah, 6_000, { beneficiaryName: 'খাবার' });
      const back = await api.post(`/donations/receipts/${gift.id}/void`, { reason: 'চেক ফেরত' });
      expect([back.status, back.body.code]).toEqual([409, 'FUND_BALANCE_LOW']);
      // Cover it from the general fund first (allowed), then void.
      await api.transfer(fund.general, fund.lillah, 1_000);
      await api.post(`/donations/receipts/${gift.id}/void`, { reason: 'চেক ফেরত' }).expect(200);
      const funds = ((await api.get('/donations/funds').expect(200)).body as DonationFundsResponse)
        .funds;
      const by = (id: string) => funds.find((f) => f.id === id)!;
      expect(by(fund.zakat).balancePaisa).toBe(60_000);
      expect(by(fund.lillah).balancePaisa).toBe(0);
      expect(by(fund.general).balancePaisa).toBe(80_000 - 5_000 - 20_000 - 1_000);
      expect(funds.every((f) => f.balancePaisa >= 0)).toBe(true);
      expect(by(fund.zakat).month).toEqual({ inPaisa: 100_000, outPaisa: 40_000 });
    });

    it('two disbursements at once: exactly one fits', async () => {
      const f = (
        await api
          .post('/donations/funds', {
            kind: 'CONSTRUCTION',
            nameBn: 'নির্মাণ',
            receiptPrefix: 'C',
            restricted: false,
          })
          .expect(201)
      ).body as { id: string };
      await api.donate(f.id, 1_000);
      const results = await Promise.all(
        [0, 1].map(() =>
          api.post('/donations/disbursements', {
            fundId: f.id,
            amountPaisa: 600,
            purpose: 'ইট',
            clientRequestId: randomUUID(),
          }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await api.funds()).find((x) => x.id === f.id)!.balancePaisa).toBe(400);
    });

    it('voids of a disbursement and a transfer, once each, audited', async () => {
      const d = await api.disburse(fund.general, 1_000);
      const voided = await api
        .post(`/donations/disbursements/${d.id}/void`, { reason: 'ফেরত এসেছে' })
        .expect(200);
      expect(voided.body).toMatchObject({ status: 'VOID' });
      await api.post(`/donations/disbursements/${d.id}/void`, { reason: 'আবার' }).expect(409);
      const tr = await api.transfer(fund.general, fund.zakat, 500);
      await api
        .post(`/donations/transfers/${tr.id}/void`, { reason: 'ভুল স্থানান্তর' })
        .expect(200);
      await api.post(`/donations/transfers/${tr.id}/void`, { reason: 'আবার' }).expect(409);
      const rows = await withTenant(h.prisma, t.tenantId, (tx) =>
        tx.auditLog.findMany({ where: { entityId: { in: [d.id, tr.id] } } }),
      );
      expect(rows.map((r) => `${r.entity}:${r.action}`).sort()).toEqual([
        'fund_disbursement:CREATE',
        'fund_disbursement:UPDATE',
        'fund_transfer:CREATE',
        'fund_transfer:UPDATE',
      ]);
    });

    it('a statement: opening, entries (voided listed, not counted), closing = balance; and its CSV', async () => {
      const st = (
        await api
          .get(`/donations/funds/${fund.lillah}/statement?from=${t.today}&to=${t.today}`)
          .expect(200)
      ).body as FundStatement;
      expect(st.openingPaisa).toBe(0);
      expect(st.closingPaisa).toBe((await api.fund('L')).balancePaisa);
      expect(st.closingPaisa).toBe(st.openingPaisa + st.inPaisa - st.outPaisa);
      const kinds = st.entries.map((e) => `${e.kind}:${e.status}`);
      expect(kinds).toEqual(
        expect.arrayContaining([
          'DONATION:ACTIVE',
          'DONATION:VOID',
          'DISBURSEMENT:ACTIVE',
          'TRANSFER_IN:ACTIVE',
        ]),
      );
      // Every line counts: an entry on its day, its void (a reversal line) on the void's day.
      expect(st.entries.reduce((sum, e) => sum + e.signedPaisa, 0)).toBe(st.inPaisa - st.outPaisa);
      expect(st.entries.some((e) => e.reversal && e.kind === 'DONATION')).toBe(true);
      const next = await api
        .get(`/donations/funds/${fund.lillah}/statement?from=9999-01-01&to=9999-01-31`)
        .expect(200);
      expect((next.body as FundStatement).openingPaisa).toBe(st.closingPaisa);
      const csv = await api
        .get(
          `/donations/funds/${fund.lillah}/statement/csv?from=${t.today}&to=${t.today}&locale=en`,
        )
        .expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.text.charCodeAt(0)).toBe(0xfeff);
      expect(csv.text).toContain('Opening balance');
      expect(csv.text).toContain('লিল্লাহ বোর্ডিং');
    });
  });

  // Review round 1 of #54 (should-fix 2): a retry is answered from the saved entry only when it is
  // the same request in every field and from the same person; anything else is
  // 422 IDEMPOTENCY_MISMATCH, never a silent replay of something else.
  describe('idempotency: every field and the person', () => {
    let t: DonationsSchool;
    let owner: ReturnType<typeof donationsApi>;
    let acc: ReturnType<typeof donationsApi>;
    let z: string;
    let g: string;

    beforeAll(async () => {
      t = await donationsSchool(h);
      owner = donationsApi(h, t.tokens.owner);
      acc = donationsApi(h, t.tokens.accountant);
      await owner.post('/donations/funds/defaults').expect(201);
      z = (await owner.fund('Z')).id;
      g = (await owner.fund('G')).id;
      await owner.donate(z, 100_000);
      await owner.donate(g, 100_000);
    });

    const mismatch = async (res: { status: number; body: { code?: string } }) =>
      expect([res.status, res.body.code]).toEqual([422, 'IDEMPOTENCY_MISMATCH']);

    it('a donation: another TrxID, donor, note or person is a mismatch; the same is a replay', async () => {
      const clientRequestId = randomUUID();
      const body = {
        fundId: z,
        amountPaisa: 50_000,
        method: 'BKASH',
        reference: 'ABC1234',
        clientRequestId,
      };
      const first = (await acc.post('/donations/receipts', body).expect(201))
        .body as DonationReceipt;
      await mismatch(
        await acc.post('/donations/receipts', {
          ...body,
          reference: 'ABC1235',
          newDonor: { name: 'নতুন দাতা' },
        }),
      );
      await mismatch(await acc.post('/donations/receipts', { ...body, reference: 'ABC1235' }));
      await mismatch(await acc.post('/donations/receipts', { ...body, note: 'অন্য নোট' }));
      await mismatch(
        await acc.post('/donations/receipts', { ...body, newDonor: { name: 'নতুন দাতা' } }),
      );
      // The owner sending the accountant's request id gets no one else's receipt.
      await mismatch(await owner.post('/donations/receipts', body));
      const again = (await acc.post('/donations/receipts', body).expect(201))
        .body as DonationReceipt;
      expect(again).toMatchObject({
        id: first.id,
        reference: 'ABC1234',
        donor: null,
        replayed: true,
      });
    });

    it('a donation from a new donor replays only with the same donor details', async () => {
      const body = {
        fundId: g,
        amountPaisa: 2_000,
        method: 'CASH',
        newDonor: { name: 'হাজী সাহেব', phone: '01711000888', address: 'হাটহাজারী' },
        clientRequestId: randomUUID(),
      };
      const first = (await acc.post('/donations/receipts', body).expect(201))
        .body as DonationReceipt;
      await mismatch(
        await acc.post('/donations/receipts', {
          ...body,
          newDonor: { ...body.newDonor, name: 'অন্য কেউ' },
        }),
      );
      await mismatch(
        await acc.post('/donations/receipts', {
          ...body,
          newDonor: undefined,
          donorId: first.donor!.id,
        }),
      );
      const again = (await acc.post('/donations/receipts', body).expect(201))
        .body as DonationReceipt;
      expect(again).toMatchObject({ id: first.id, replayed: true });
      const donors = await withTenant(h.prisma, t.tenantId, (tx) =>
        tx.donor.count({ where: { name: 'হাজী সাহেব' } }),
      );
      expect(donors).toBe(1);
    });

    it('a disbursement: another beneficiary, purpose, note or person is a mismatch', async () => {
      const body = {
        fundId: z,
        amountPaisa: 5_000,
        purpose: 'বই কেনা',
        studentId: t.studentIds[0],
        clientRequestId: randomUUID(),
      };
      const first = (await owner.post('/donations/disbursements', body).expect(201)).body as {
        id: string;
      };
      await mismatch(
        await owner.post('/donations/disbursements', {
          ...body,
          studentId: null,
          beneficiaryName: 'অন্য কেউ',
        }),
      );
      await mismatch(
        await owner.post('/donations/disbursements', { ...body, studentId: t.studentIds[1] }),
      );
      await mismatch(await owner.post('/donations/disbursements', { ...body, purpose: 'খাতা' }));
      await mismatch(await owner.post('/donations/disbursements', { ...body, note: 'নোট' }));
      await mismatch(await donationsApi(h, t.tokens.admin).post('/donations/disbursements', body));
      const again = await owner.post('/donations/disbursements', body).expect(201);
      expect(again.body).toMatchObject({ id: first.id, replayed: true });
    });

    it('a transfer: another reason, fund or person is a mismatch', async () => {
      const body = {
        fromFundId: g,
        toFundId: z,
        amountPaisa: 1_000,
        reason: 'যাকাত তহবিলে সহায়তা',
        clientRequestId: randomUUID(),
      };
      const first = (await owner.post('/donations/transfers', body).expect(201)).body as {
        id: string;
      };
      await mismatch(await owner.post('/donations/transfers', { ...body, reason: 'অন্য কারণ' }));
      await mismatch(await donationsApi(h, t.tokens.admin).post('/donations/transfers', body));
      const again = await owner.post('/donations/transfers', body).expect(201);
      expect(again.body).toMatchObject({ id: first.id, replayed: true });
    });
  });

  // Review round 1 of #54 (should-fix 4, MD-26): one bKash or Nagad transaction is never counted
  // both as a fee and as a donation. The donations module asks the fees module (FeeTrxIds),
  // under the fees module's own per-TrxID lock, never reading fee tables itself.
  describe('a TrxID already used in fees', () => {
    it('a live fee payment or a waiting fee submission with that TrxID refuses the donation', async () => {
      const t = await donationsSchool(h, { modules: ['FEES', 'DONATIONS'] });
      const owner = donationsApi(h, t.tokens.owner);
      await owner.post('/donations/funds/defaults').expect(201);
      const z = (await owner.fund('Z')).id;
      const day = new Date(`${t.today}T00:00:00Z`);
      await withTenant(h.prisma, t.tenantId, async (tx) => {
        const account = await tx.feeMobileAccount.create({
          data: {
            tenantId: t.tenantId,
            method: 'BKASH',
            phone: '+8801711000123',
            kind: 'PERSONAL',
          },
        });
        await tx.feeMobileSubmission.create({
          data: {
            tenantId: t.tenantId,
            studentId: t.studentIds[0]!,
            method: 'BKASH',
            accountId: account.id,
            amountPaisa: 1_000,
            trxId: 'FEESUB1234',
            senderPhone: '+8801811000999',
            sentOn: day,
            submittedById: t.userIds.owner,
            submitter: 'STAFF',
            clientRequestId: randomUUID(),
          },
        });
        await tx.feePayment.create({
          data: {
            tenantId: t.tenantId,
            studentId: t.studentIds[1]!,
            receiptYear: Number(t.today.slice(0, 4)),
            receiptNo: 1,
            method: 'NAGAD',
            channel: 'MOBILE_MANUAL',
            amountPaisa: 1_000,
            paidOn: day,
            recordedOn: day,
            trxId: 'FEEPAY5678',
            senderPhone: '+8801811000998',
            collectedById: t.userIds.owner,
            clientRequestId: randomUUID(),
          },
        });
      });
      for (const [method, reference] of [
        ['BKASH', 'FEESUB1234'],
        ['NAGAD', 'feepay-5678'],
      ] as const) {
        const res = await owner.post('/donations/receipts', {
          fundId: z,
          amountPaisa: 1_000,
          method,
          reference,
          clientRequestId: randomUUID(),
        });
        expect([res.status, res.body.code], `${method} ${reference}`).toEqual([409, 'TRX_USED']);
      }
      // The same characters under the other service are another transaction.
      const other = await owner.donate(z, 1_000, { method: 'NAGAD', reference: 'FEESUB1234' });
      expect(other.reference).toBe('FEESUB1234');
    });

    it('a bKash or Nagad TrxID is 6–20 letters and digits, as in fees', async () => {
      await accountant.donate(general, 100, { method: 'BKASH', reference: 'AB12' }, 400);
      await accountant.donate(general, 100, { method: 'NAGAD', reference: 'A'.repeat(21) }, 400);
      const ok = await accountant.donate(general, 100, {
        method: 'BKASH',
        reference: 'trx-77 66 55',
      });
      expect(ok.reference).toBe('TRX776655');
      // A cheque keeps its hyphen.
      const cheque = await accountant.donate(general, 100, { method: 'BANK', reference: 'chq-77' });
      expect(cheque.reference).toBe('CHQ-77');
    });
  });

  // Review round 1 of #54 (nit 10): bounded reads.
  describe('limits', () => {
    it('a day of receipts comes in pages; a statement covers at most 366 days', async () => {
      const page = (
        await accountant.get(`/donations/receipts?date=${s.today}&pageSize=2`).expect(200)
      ).body as DonationReceiptsPage;
      expect(page.items).toHaveLength(2);
      expect(page).toMatchObject({ page: 1, pageSize: 2 });
      expect(page.total).toBeGreaterThan(2);
      const next = (
        await accountant.get(`/donations/receipts?date=${s.today}&pageSize=2&page=2`).expect(200)
      ).body as DonationReceiptsPage;
      expect(next.items.map((d) => d.id)).not.toContain(page.items[0]!.id);
      await accountant.get('/donations/receipts?pageSize=500').expect(400);
      await accountant
        .get(`/donations/funds/${zakat}/statement?from=2024-01-01&to=2026-01-01`)
        .expect(400);
    });
  });

  // Review round 2 of #54 (should-fix 1): under REPEATABLE READ the snapshot predates the wait
  // for the TrxID's lock, so a fee that committed meanwhile would be missed. MD-31 pins every
  // transaction of the API at READ COMMITTED, so a session (or database) default of REPEATABLE
  // READ no longer reaches the check; the check still refuses to run outside READ COMMITTED
  // (defence in depth), e.g. in the export's read-only snapshot, the one REPEATABLE READ
  // transaction left.
  describe('the fees TrxID check runs only at READ COMMITTED', () => {
    const inTransaction = async (
      session: 'READ COMMITTED' | 'REPEATABLE READ',
      snapshot = false,
    ) => {
      const client = createPrismaClient(process.env['DATABASE_URL']!, { max: 1 });
      await client.$executeRawUnsafe(
        `SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL ${session}`,
      );
      try {
        return await withTenant(
          client,
          s.tenantId,
          async (tx) => {
            const db = { tx } as unknown as Db;
            const ids = new FeeTrxIds(db, new DonationTrxIds(db));
            await ids.lock('BKASH', 'RRCHECK123');
            return ids.inUse('BKASH', 'RRCHECK123');
          },
          { snapshot },
        );
      } finally {
        await client.$disconnect();
      }
    };

    it('answers at READ COMMITTED, also with the session left at REPEATABLE READ (MD-31)', async () => {
      expect(await inTransaction('READ COMMITTED')).toBe(false);
      expect(await inTransaction('REPEATABLE READ')).toBe(false);
    });

    it('refuses in the read-only REPEATABLE READ snapshot', async () => {
      await expect(inTransaction('READ COMMITTED', true)).rejects.toMatchObject({
        response: { code: 'TRANSACTION_ISOLATION' },
      });
    });
  });

  // Review round 2 of #54 (nit 5): ids may arrive in upper case (z.uuid() accepts it); the
  // database returns lower case. A retry must still be a replay, and nothing may 500.
  describe('upper-case ids', () => {
    it('donations, disbursements, transfers and a fund edit accept them; a retry replays', async () => {
      const t = await donationsSchool(h);
      const owner = donationsApi(h, t.tokens.owner);
      await owner.post('/donations/funds/defaults').expect(201);
      const Z = (await owner.fund('Z')).id.toUpperCase();
      const G = (await owner.fund('G')).id.toUpperCase();
      const gift = {
        fundId: G,
        amountPaisa: 50_000,
        method: 'CASH',
        clientRequestId: randomUUID().toUpperCase(),
      };
      const first = (await owner.post('/donations/receipts', gift).expect(201))
        .body as DonationReceipt;
      const again = (await owner.post('/donations/receipts', gift).expect(201))
        .body as DonationReceipt;
      expect(again).toMatchObject({ id: first.id, replayed: true });
      await owner.donate(Z.toLowerCase(), 50_000);

      const pay = {
        fundId: Z,
        amountPaisa: 1_000,
        purpose: 'বই',
        studentId: t.studentIds[0]!.toUpperCase(),
        clientRequestId: randomUUID().toUpperCase(),
      };
      const paid = await owner.post('/donations/disbursements', pay).expect(201);
      const paidAgain = await owner.post('/donations/disbursements', pay).expect(201);
      expect(paidAgain.body).toMatchObject({ id: paid.body.id, replayed: true });

      const move = {
        fromFundId: G,
        toFundId: Z,
        amountPaisa: 1_000,
        reason: 'যাকাতে সহায়তা',
        clientRequestId: randomUUID().toUpperCase(),
      };
      const moved = await owner.post('/donations/transfers', move).expect(201);
      const movedAgain = await owner.post('/donations/transfers', move).expect(201);
      expect(movedAgain.body).toMatchObject({ id: moved.body.id, replayed: true });

      await owner.patch(`/donations/funds/${G}`, { sortOrder: 7 }).expect(200);
      await owner
        .post(`/donations/disbursements/${(paid.body as { id: string }).id.toUpperCase()}/void`, {
          reason: 'ভুল এন্ট্রি',
        })
        .expect(200);
    });
  });

  describe('the closing', () => {
    it('per collector, method and fund; a void counts on the day it is made; an accountant sees their own', async () => {
      const t = await donationsSchool(h);
      const owner = donationsApi(h, t.tokens.owner);
      const acc = donationsApi(h, t.tokens.accountant);
      await owner.post('/donations/funds/defaults').expect(201);
      const z = (await owner.fund('Z')).id;
      const g = (await owner.fund('G')).id;
      await acc.donate(z, 10_000);
      await acc.donate(g, 2_000, { method: 'BKASH', reference: `BK${Date.now()}` });
      const gone = await acc.donate(g, 500);
      await owner.donate(g, 1_000);
      await owner
        .post(`/donations/receipts/${gone.id}/void`, { reason: 'ভুল এন্ট্রি' })
        .expect(200);
      const all = (await owner.get('/donations/closing').expect(200)).body as DonationClosing;
      const mine = all.collectors.find((c) => c.collector.id === t.userIds.accountant)!;
      expect(mine.collected).toEqual({ count: 3, amountPaisa: 12_500 });
      expect(mine.voided.map((v) => v.amountPaisa)).toEqual([500]);
      expect(mine.netPaisa).toBe(12_000);
      expect(mine.cashInHandPaisa).toBe(10_000);
      expect(mine.byFund.map((f) => [f.fundId, f.amountPaisa]).sort()).toEqual(
        [
          [z, 10_000],
          [g, 2_000],
        ].sort(),
      );
      expect(all.total).toEqual({
        collectedPaisa: 13_500,
        voidedPaisa: 500,
        netPaisa: 13_000,
        cashInHandPaisa: 11_000,
      });
      const own = (await acc.get('/donations/closing').expect(200)).body as DonationClosing;
      expect(own.collectors.map((c) => c.collector.id)).toEqual([t.userIds.accountant]);
      const theirs = await acc.get(`/donations/closing?collectorId=${t.userIds.owner}`).expect(403);
      expect(theirs.body.code).toBe('OWN_CLOSING_ONLY');
    });
  });
});
