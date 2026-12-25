import { withTenant } from '@jantrik/db';
import {
  addDays,
  formatBdPhone,
  type IsoDate,
  type LibraryAccess,
  type LibraryCategoryView,
  type LibraryClassOption,
  type LibraryCopyLookup,
  type LibraryKeeperView,
  type LibraryLabel,
  type LibraryLoanResult,
  type LibraryMemberDetail,
  type LibraryMemberHit,
  type LibraryMostBorrowed,
  type LibraryOverdue,
  type LibrarySettingsView,
  type LibrarySummary,
  type LibraryTitleDetail,
  type LibraryTitlesPage,
} from '@jantrik/shared';
import { admissionSchool, api, type AdmissionSchool } from './support/admission.js';
import {
  addMember,
  createHarness,
  otpLogin,
  randomPhone,
  testToday,
  type Harness,
} from './support/harness.js';

const bn = (s: string) => s.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);

/**
 * Phase 2 item 4, the library (docs/plans/phase2.md → P2-4, docs/library.md): who may do what,
 * categories, titles and their copies' numbers, issue with its limits and dates, return, renew, a
 * copy's state by hand, members, the overdue list and its CSV, the home page, and institutes kept
 * apart.
 */
describe('library', () => {
  let h: Harness;
  let s: AdmissionSchool;
  let other: AdmissionSchool;
  let today: IsoDate;
  /** A STAFF member made keeper, and a TEACHER who borrows (and is not a keeper). */
  let keeper: { userId: string; token: string };
  let lender: { userId: string; token: string };
  /** Class 6 ক this year: rolls 1–4; `gone` has no enrolment this year. */
  let pupils: { id: string; code: string; nameBn: string; roll: number }[];
  let gone: string;
  let guardianPhone: string;
  let sectionId: string;

  const admin = () => api(h, s.tokens.admin);
  const desk = () => api(h, keeper.token);
  const teacher = () => api(h, s.tokens.teacher);
  const student = (i: number) => ({ kind: 'STUDENT', id: pupils[i]!.id });
  const issue = (body: Record<string, unknown>, who = desk()) => who.post('/library/loans', body);
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const newTitle = async (body: Record<string, unknown>) =>
    (await admin().post('/library/titles', body).expect(201)).body as LibraryTitleDetail;
  const rulesOf = (v: LibrarySettingsView) => ({
    studentLoanDays: v.studentLoanDays,
    staffLoanDays: v.staffLoanDays,
    studentMaxLoans: v.studentMaxLoans,
    staffMaxLoans: v.staffMaxLoans,
    maxRenewals: v.maxRenewals,
    accessionPrefix: v.accessionPrefix,
  });
  const titleOf = async (id: string) =>
    (await admin().get(`/library/titles/${id}`).expect(200)).body as LibraryTitleDetail;

  beforeAll(async () => {
    h = await createHarness();
    s = await admissionSchool(h, { modules: ['LIBRARY'] });
    other = await admissionSchool(h, { modules: ['LIBRARY'] });
    today = testToday(h);
    sectionId = s.sectionThisYear;
    guardianPhone = randomPhone();
    const made = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const out: { id: string; code: string; nameBn: string; roll: number }[] = [];
      const names = ['সুমাইয়া ইসলাম', 'রাকিব হাসান', 'নুসরাত জাহান', 'তানভীর আলম'];
      for (let i = 0; i < names.length; i++) {
        const code = `LIB-${s.year}-00${i + 1}`;
        const st = await tx.student.create({
          data: {
            tenantId: s.tenantId,
            studentCode: code,
            nameBn: names[i]!,
            nameEn: `Pupil ${i}`,
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: s.tenantId,
            studentId: st.id,
            academicYearId: s.yearId,
            classLevelId: s.class6,
            sectionId: s.sectionThisYear,
            roll: i + 1,
          },
        });
        out.push({ id: st.id, code, nameBn: names[i]!, roll: i + 1 });
      }
      const g = await tx.guardian.create({
        data: { tenantId: s.tenantId, nameBn: 'অভিভাবক', phone: guardianPhone },
      });
      await tx.studentGuardian.create({
        data: {
          tenantId: s.tenantId,
          studentId: out[0]!.id,
          guardianId: g.id,
          relation: 'FATHER',
          isPrimary: true,
        },
      });
      const left = await tx.student.create({
        data: { tenantId: s.tenantId, studentCode: `LIB-${s.year}-099`, nameBn: 'পুরোনো' },
      });
      return { out, gone: left.id };
    });
    pupils = made.out;
    gone = made.gone;
    const member = async (roles: ('STAFF' | 'TEACHER')[], name: string) => {
      const m = await addMember(h, s.tenantId, { roles, name });
      return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
    };
    keeper = await member(['STAFF'], 'Library Keeper');
    lender = await member(['TEACHER'], 'Borrowing Teacher');
  });

  afterAll(() => h.close());

  describe('who may do what', () => {
    it('OWNER/ADMIN name keepers; a keeper lends but does not manage; other staff read the catalogue', async () => {
      const mine = (await teacher().get('/library/access').expect(200)).body as LibraryAccess;
      expect(mine).toEqual({ manage: false, keeper: false, circulate: false });
      expect((await desk().get('/library/access').expect(200)).body).toMatchObject({
        circulate: false,
      });
      // Not a keeper yet.
      const before = await desk().get('/library/summary');
      expect(before.status).toBe(403);
      expect(before.body.code).toBe('LIBRARY_KEEPERS_ONLY');
      await desk().post('/library/keepers', { userId: keeper.userId }).expect(403);
      const candidates = (await admin().get('/library/keepers/candidates').expect(200)).body as {
        userId: string;
      }[];
      expect(candidates.map((c) => c.userId)).toContain(keeper.userId);
      let keepers = (await admin().post('/library/keepers', { userId: keeper.userId }).expect(201))
        .body as LibraryKeeperView[];
      expect(keepers.map((k) => k.userId)).toEqual([keeper.userId]);
      // Twice is the same list; a stranger is not staff here.
      await admin().post('/library/keepers', { userId: keeper.userId }).expect(201);
      const stranger = await addMember(h, other.tenantId, { roles: ['TEACHER'] });
      const notStaff = await admin().post('/library/keepers', { userId: stranger.userId });
      expect(notStaff.status).toBe(422);
      expect(notStaff.body.code).toBe('KEEPER_NOT_STAFF');
      expect((await desk().get('/library/access').expect(200)).body).toEqual({
        manage: false,
        keeper: true,
        circulate: true,
      });
      await desk().get('/library/summary').expect(200);
      // The keeper may not change the rules, the keepers or the titles.
      await desk()
        .put('/library/settings', {
          studentLoanDays: 14,
          staffLoanDays: 30,
          studentMaxLoans: 2,
          staffMaxLoans: 5,
          maxRenewals: 2,
          accessionPrefix: 'L',
        })
        .expect(403);
      const noTitle = await desk().post('/library/titles', { title: 'বই' });
      expect(noTitle.status).toBe(403);
      expect(noTitle.body.code).toBe('LIBRARY_ADMIN_ONLY');
      // Removing keeps the row; the keeper is back by a second add.
      keepers = (await admin().post(`/library/keepers/${keeper.userId}/remove`).expect(200))
        .body as LibraryKeeperView[];
      expect(keepers).toEqual([]);
      await desk().get('/library/summary').expect(403);
      await admin().post(`/library/keepers/${keeper.userId}/remove`).expect(404);
      await admin().post('/library/keepers', { userId: keeper.userId }).expect(201);
      const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.libraryKeeper.findMany({ where: { userId: keeper.userId } }),
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.removedAt).toBeNull();
      expect((await audits(rows[0]!.id)).map((a) => a.action)).toEqual([
        'CREATE',
        'UPDATE',
        'UPDATE',
      ]);
    });
  });

  describe('categories and settings', () => {
    it('OWNER/ADMIN’s first read adds ten categories once (other staff write nothing); they add, rename and turn one off', async () => {
      // Other staff, the keeper too, only read: nothing is written for them.
      expect((await teacher().get('/library/categories').expect(200)).body).toEqual([]);
      expect((await desk().get('/library/categories').expect(200)).body).toEqual([]);
      const written = await withTenant(h.prisma, s.tenantId, async (tx) => ({
        rows: await tx.libraryCategory.count(),
        audits: await tx.auditLog.count({ where: { entity: 'library_category' } }),
      }));
      expect(written).toEqual({ rows: 0, audits: 0 });
      const list = (await admin().get('/library/categories').expect(200))
        .body as LibraryCategoryView[];
      expect(list).toHaveLength(10);
      expect(list[0]).toMatchObject({ nameBn: 'পাঠ্যবই', nameEn: 'Textbooks', isActive: true });
      const again = (await teacher().get('/library/categories').expect(200))
        .body as LibraryCategoryView[];
      expect(again.map((c) => c.id)).toEqual(list.map((c) => c.id));
      const theirs = (await api(h, other.tokens.admin).get('/library/categories').expect(200))
        .body as LibraryCategoryView[];
      expect(theirs.some((c) => list.some((x) => x.id === c.id))).toBe(false);

      await teacher().post('/library/categories', { nameBn: 'ম্যাগাজিন' }).expect(403);
      const added = (
        await admin()
          .post('/library/categories', { nameBn: 'ম্যাগাজিন', nameEn: 'Magazines' })
          .expect(201)
      ).body as LibraryCategoryView[];
      const mag = added.find((c) => c.nameEn === 'Magazines')!;
      expect((await admin().post('/library/categories', { nameBn: 'ম্যাগাজিন' })).body.code).toBe(
        'DUPLICATE',
      );
      await admin().patch(`/library/categories/${mag.id}`, { isActive: false }).expect(200);
      const off = await admin().post('/library/titles', { title: 'কিশোর আলো', categoryId: mag.id });
      expect(off.status).toBe(422);
      expect(off.body.code).toBe('CATEGORY_OFF');
      await admin()
        .put('/library/categories/order', { ids: [mag.id] })
        .expect(422);
    });

    it('the defaults apply until OWNER/ADMIN save; the prefix numbers new copies', async () => {
      const view = (await desk().get('/library/settings').expect(200)).body as LibrarySettingsView;
      expect(view).toMatchObject({
        studentLoanDays: 14,
        staffLoanDays: 30,
        studentMaxLoans: 2,
        staffMaxLoans: 5,
        maxRenewals: 2,
        accessionPrefix: 'L',
        nextAccessionNo: 'L-000001',
        updatedAt: null,
      });
      await teacher().get('/library/settings').expect(403);
      const bad = await admin().put('/library/settings', { ...rulesOf(view), studentLoanDays: 0 });
      expect(bad.status).toBe(400);
    });
  });

  describe('titles and copies', () => {
    let first: LibraryTitleDetail;

    it('a title with N copies takes the next numbers; typed numbers must be free', async () => {
      first = await newTitle({
        title: 'আম আঁটির ভেঁপু',
        authors: 'বিভূতিভূষণ বন্দ্যোপাধ্যায়',
        isbn: bn('978-0-306-40615-7'),
        copies: 3,
        shelf: 'A-1',
      });
      expect(first.isbn).toBe('9780306406157');
      expect(first.copies).toBe(3);
      expect(first.available).toBe(3);
      expect(first.copyList.map((c) => c.accessionNo)).toEqual([
        'L-000001',
        'L-000002',
        'L-000003',
      ]);
      expect(first.copyList.every((c) => c.state === 'AVAILABLE')).toBe(true);

      // A typed number in the counter's way is skipped by the next auto number.
      const typed = await newTitle({ title: 'পথের পাঁচালী', accessionNos: ['l-000004', 'OLD/12'] });
      expect(typed.copyList.map((c) => c.accessionNo)).toEqual(['L-000004', 'OLD/12']);
      const more = (
        await desk().post(`/library/titles/${first.id}/copies`, { count: 2 }).expect(201)
      ).body as LibraryTitleDetail;
      expect(more.copyList.map((c) => c.accessionNo)).toEqual([
        'L-000001',
        'L-000002',
        'L-000003',
        'L-000005',
        'L-000006',
      ]);
      const taken = await desk().post(`/library/titles/${first.id}/copies`, {
        accessionNos: ['OLD/12', 'NEW-1'],
      });
      expect(taken.status).toBe(409);
      expect(taken.body).toMatchObject({ code: 'ACCESSION_TAKEN', accessionNos: ['OLD/12'] });
      // Another institute numbers its own copies from 1.
      const theirs = (
        await api(h, other.tokens.admin)
          .post('/library/titles', { title: 'আম আঁটির ভেঁপু', copies: 1 })
          .expect(201)
      ).body as LibraryTitleDetail;
      expect(theirs.copyList[0]!.accessionNo).toBe('L-000001');

      // A wrong ISBN check digit, a bad number.
      expect(
        (await admin().post('/library/titles', { title: 'x', isbn: '9780306406158' })).status,
      ).toBe(400);
      expect(
        (await admin().post('/library/titles', { title: 'x', accessionNos: ['#1'] })).status,
      ).toBe(400);
      // A batch of copies is one row on its title, with the numbers.
      expect((await audits(first.id)).map((a) => [a.entity, a.action, a.newValues])).toEqual([
        ['library_title', 'CREATE', expect.objectContaining({ title: 'আম আঁটির ভেঁপু' })],
        [
          'library_title',
          'UPDATE',
          { copiesAdded: 3, accessionNos: ['L-000001', 'L-000002', 'L-000003'] },
        ],
        ['library_title', 'UPDATE', { copiesAdded: 2, accessionNos: ['L-000005', 'L-000006'] }],
      ]);
    });

    it('a new prefix numbers new copies; editing needs a fresh copy (409 STALE)', async () => {
      const settings = (await admin().get('/library/settings').expect(200))
        .body as LibrarySettingsView;
      const saved = (
        await admin()
          .put('/library/settings', { ...rulesOf(settings), accessionPrefix: 'bk' })
          .expect(200)
      ).body as LibrarySettingsView;
      expect(saved.accessionPrefix).toBe('BK');
      expect(saved.nextAccessionNo).toBe('BK-000007');
      expect(saved.updatedAt).not.toBeNull();
      const t = await newTitle({ title: 'চাঁদের পাহাড়', copies: 1 });
      expect(t.copyList[0]!.accessionNo).toBe('BK-000007');
      // Back to L for the rest.
      await admin().put('/library/settings', rulesOf(settings)).expect(200);

      const edited = (
        await admin()
          .patch(`/library/titles/${first.id}`, {
            publisher: 'মিত্র ও ঘোষ',
            updatedAt: first.updatedAt,
          })
          .expect(200)
      ).body as LibraryTitleDetail;
      expect(edited.publisher).toBe('মিত্র ও ঘোষ');
      const stale = await admin().patch(`/library/titles/${first.id}`, {
        shelf: 'B-2',
        updatedAt: first.updatedAt,
      });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('STALE');
      await desk()
        .patch(`/library/titles/${first.id}`, { shelf: 'B-2', updatedAt: edited.updatedAt })
        .expect(403);
    });

    it('every staff role searches the catalogue by title, ISBN or a copy’s number', async () => {
      const byTitle = (
        await teacher()
          .get(`/library/titles?q=${encodeURIComponent('আঁটির')}`)
          .expect(200)
      ).body as LibraryTitlesPage;
      expect(byTitle.items.map((t) => t.id)).toEqual([first.id]);
      const byIsbn = (await teacher().get('/library/titles?q=978-0306406157').expect(200))
        .body as LibraryTitlesPage;
      expect(byIsbn.items.map((t) => t.id)).toEqual([first.id]);
      const byNo = (
        await teacher()
          .get(`/library/titles?q=${encodeURIComponent(bn('l-000005'))}`)
          .expect(200)
      ).body as LibraryTitlesPage;
      expect(byNo.items.map((t) => t.id)).toEqual([first.id]);
      // Labels and the scanned copy are the desk's.
      await teacher().get(`/library/labels?titleId=${first.id}`).expect(403);
      const labels = (await desk().get(`/library/labels?titleId=${first.id}`).expect(200))
        .body as LibraryLabel[];
      expect(labels.map((l) => l.accessionNo)).toEqual([
        'L-000001',
        'L-000002',
        'L-000003',
        'L-000005',
        'L-000006',
      ]);
      const recent = (await desk().get('/library/labels?recent=1').expect(200))
        .body as LibraryLabel[];
      expect(recent[0]!.accessionNo).toBe('BK-000007');
      const lookup = (
        await desk()
          .get(`/library/copies/lookup?accessionNo=${encodeURIComponent(bn('l-000002'))}`)
          .expect(200)
      ).body as LibraryCopyLookup;
      expect(lookup).toMatchObject({ accessionNo: 'L-000002', state: 'AVAILABLE', loan: null });
      const none = await desk().get('/library/copies/lookup?accessionNo=L-999999');
      expect(none.status).toBe(404);
      expect(none.body.code).toBe('COPY_NOT_FOUND');
    });
  });

  describe('lending', () => {
    it('issues a copy on the shelf to an active member, due after the loan days', async () => {
      const r = (await issue({ accessionNo: bn('l-000001'), member: student(0) }).expect(201))
        .body as LibraryLoanResult;
      expect(r.copyState).toBe('ON_LOAN');
      expect(r.loan).toMatchObject({
        issuedOn: today,
        dueOn: addDays(today, 14),
        renewals: 0,
        daysOverdue: 0,
        member: { kind: 'STUDENT', id: pupils[0]!.id, roll: 1 },
        copy: { accessionNo: 'L-000001' },
      });
      const again = await issue({ accessionNo: 'L-000001', member: student(1) });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'COPY_NOT_AVAILABLE', state: 'ON_LOAN' });
      // A teacher borrows for the staff's days; a teacher who is not a keeper may not lend.
      const staffLoan = (
        await issue({
          accessionNo: 'L-000002',
          member: { kind: 'STAFF', id: lender.userId },
        }).expect(201)
      ).body as LibraryLoanResult;
      expect(staffLoan.loan.dueOn).toBe(addDays(today, 30));
      expect((await issue({ accessionNo: 'L-000003', member: student(1) }, teacher())).status).toBe(
        403,
      );
      // Not enrolled this year; nobody here.
      const left = await issue({ accessionNo: 'L-000003', member: { kind: 'STUDENT', id: gone } });
      expect(left.status).toBe(422);
      expect(left.body.code).toBe('MEMBER_NOT_ACTIVE');
      const stranger = await addMember(h, other.tenantId, { roles: ['TEACHER'] });
      await issue({
        accessionNo: 'L-000003',
        member: { kind: 'STAFF', id: stranger.userId },
      }).expect(404);
    });

    it('two desks issuing one copy at once: one wins', async () => {
      const [a, b] = await Promise.all([
        issue({ accessionNo: 'L-000003', member: student(2) }),
        issue({ accessionNo: 'L-000003', member: student(3) }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const open = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.libraryLoan.count({ where: { copy: { accessionNo: 'L-000003' }, closedAt: null } }),
      );
      expect(open).toBe(1);
      // Back on the shelf for the next tests.
      await desk().post('/library/loans/return', { accessionNo: 'L-000003' }).expect(200);
    });

    it('dates: today or up to 60 days back, never ahead; a due date not before the usual one', async () => {
      const future = await issue({
        accessionNo: 'L-000003',
        member: student(1),
        issuedOn: addDays(today, 1),
      });
      expect(future.status).toBe(422);
      expect(future.body.code).toBe('ISSUE_DATE');
      const old = await issue({
        accessionNo: 'L-000003',
        member: student(1),
        issuedOn: addDays(today, -61),
      });
      expect(old.body.code).toBe('ISSUE_DATE');
      const early = await issue({
        accessionNo: 'L-000003',
        member: student(1),
        dueOn: addDays(today, 3),
      });
      expect(early.status).toBe(422);
      expect(early.body.code).toBe('DUE_DATE');
      const later = (
        await issue({
          accessionNo: 'L-000003',
          member: student(1),
          dueOn: addDays(today, 20),
        }).expect(201)
      ).body as LibraryLoanResult;
      expect(later.loan.dueOn).toBe(addDays(today, 20));
    });

    it('the limit and a late book stop an issue unless OWNER/ADMIN override (audited)', async () => {
      // Pupil 1 has one book; a second from 20 days back is late at once (14 days).
      const late = (
        await issue({
          accessionNo: 'L-000005',
          member: student(1),
          issuedOn: addDays(today, -20),
        }).expect(201)
      ).body as LibraryLoanResult;
      expect(late.loan.daysOverdue).toBe(6);
      // At the limit (2) and late: the keeper may not override.
      const limit = await issue({ accessionNo: 'L-000006', member: student(1) });
      expect(limit.status).toBe(409);
      expect(limit.body.code).toBe('MEMBER_OVERDUE');
      const keeperOverride = await issue({
        accessionNo: 'L-000006',
        member: student(1),
        override: true,
      });
      expect(keeperOverride.status).toBe(403);
      expect(keeperOverride.body.code).toBe('OVERRIDE_ADMIN_ONLY');
      const r = (
        await issue(
          { accessionNo: 'L-000006', member: student(1), override: true },
          admin(),
        ).expect(201)
      ).body as LibraryLoanResult;
      const log = await audits(r.loan.id);
      expect(log[0]!.newValues).toMatchObject({ overrides: ['MEMBER_OVERDUE', 'LOAN_LIMIT'] });
      // A member with no late book but at the limit: LOAN_LIMIT.
      const t = await newTitle({ title: 'ঠাকুরমার ঝুলি', copies: 3 });
      const nos = t.copyList.map((c) => c.accessionNo);
      await issue({ accessionNo: nos[0], member: student(3) }).expect(201);
      await issue({ accessionNo: nos[1], member: student(3) }).expect(201);
      const full = await issue({ accessionNo: nos[2], member: student(3) });
      expect(full.status).toBe(409);
      expect(full.body).toMatchObject({ code: 'LOAN_LIMIT', limit: 2, open: 2 });
    });

    it('returns by the scanned number or from the loan; damaged keeps the copy off the shelf', async () => {
      const back = (
        await desk()
          .post('/library/loans/return', { accessionNo: bn('l-000002') })
          .expect(200)
      ).body as LibraryLoanResult;
      expect(back.copyState).toBe('AVAILABLE');
      expect(back.loan).toMatchObject({ closedOn: today, closedAs: 'RETURNED', daysOverdue: 0 });
      const twice = await desk().post('/library/loans/return', { accessionNo: 'L-000002' });
      expect(twice.status).toBe(409);
      expect(twice.body).toMatchObject({ code: 'NOT_ON_LOAN', state: 'AVAILABLE' });

      const lookup = (await desk().get('/library/copies/lookup?accessionNo=L-000005').expect(200))
        .body as LibraryCopyLookup;
      const torn = (
        await desk()
          .post(`/library/loans/${lookup.loan!.id}/return`, { damaged: true, note: 'মলাট ছেঁড়া' })
          .expect(200)
      ).body as LibraryLoanResult;
      expect(torn.copyState).toBe('DAMAGED');
      expect(torn.loan.daysOverdue).toBe(6);
      // The copy's change of state is audited on the copy, as a change by hand is.
      expect((await audits(lookup.id)).map((a) => [a.entity, a.action, a.newValues])).toEqual([
        [
          'library_copy',
          'UPDATE',
          expect.objectContaining({ state: 'DAMAGED', stateNote: 'মলাট ছেঁড়া' }),
        ],
      ]);
      const closed = await desk().post(`/library/loans/${lookup.loan!.id}/return`, {});
      expect(closed.status).toBe(409);
      expect(closed.body.code).toBe('LOAN_CLOSED');
      const damaged = await issue({ accessionNo: 'L-000005', member: student(2) });
      expect(damaged.body).toMatchObject({ code: 'COPY_NOT_AVAILABLE', state: 'DAMAGED' });
    });

    it('renews up to the limit; a late loan only with an OWNER/ADMIN override, from today', async () => {
      const loan = (await issue({ accessionNo: 'L-000002', member: student(2) }).expect(201))
        .body as LibraryLoanResult;
      const once = (await desk().post(`/library/loans/${loan.loan.id}/renew`).expect(200))
        .body as LibraryLoanResult;
      expect(once.loan).toMatchObject({ dueOn: addDays(today, 28), renewals: 1 });
      await desk().post(`/library/loans/${loan.loan.id}/renew`).expect(200);
      const third = await desk().post(`/library/loans/${loan.loan.id}/renew`);
      expect(third.status).toBe(409);
      expect(third.body).toMatchObject({ code: 'RENEWAL_LIMIT', limit: 2 });

      // A late loan: the teacher's, from 40 days back (due 10 days ago).
      const t = await newTitle({ title: 'হাসির গল্প', copies: 1 });
      const lateLoan = (
        await issue({
          accessionNo: t.copyList[0]!.accessionNo,
          member: { kind: 'STAFF', id: lender.userId },
          issuedOn: addDays(today, -40),
        }).expect(201)
      ).body as LibraryLoanResult;
      const refused = await desk().post(`/library/loans/${lateLoan.loan.id}/renew`);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('LOAN_OVERDUE');
      expect(
        (await desk().post(`/library/loans/${lateLoan.loan.id}/renew`, { override: true })).status,
      ).toBe(403);
      const renewed = (
        await admin()
          .post(`/library/loans/${lateLoan.loan.id}/renew`, { override: true })
          .expect(200)
      ).body as LibraryLoanResult;
      expect(renewed.loan).toMatchObject({
        dueOn: addDays(today, 30),
        renewals: 1,
        daysOverdue: 0,
      });
    });

    it('a copy lost while out closes its loan as lost; withdrawing is OWNER/ADMIN’s; stale is 409', async () => {
      const t = await newTitle({ title: 'ছোটদের রামায়ণ', copies: 2 });
      const [c1, c2] = t.copyList;
      const out = (await issue({ accessionNo: c1!.accessionNo, member: student(0) }).expect(201))
        .body as LibraryLoanResult;
      let detail = await titleOf(t.id);
      const fresh = detail.copyList.find((c) => c.id === c1!.id)!;
      expect(fresh.loan?.member.id).toBe(pupils[0]!.id);
      const onLoan = await desk().post(`/library/copies/${c1!.id}/state`, {
        state: 'DAMAGED',
        updatedAt: fresh.updatedAt,
      });
      expect(onLoan.status).toBe(409);
      expect(onLoan.body.code).toBe('COPY_ON_LOAN');
      const stale = await desk().post(`/library/copies/${c1!.id}/state`, {
        state: 'LOST',
        updatedAt: c1!.updatedAt,
      });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('STALE');
      detail = (
        await desk()
          .post(`/library/copies/${c1!.id}/state`, {
            state: 'LOST',
            note: 'বাড়িতে হারিয়েছে',
            updatedAt: fresh.updatedAt,
          })
          .expect(200)
      ).body as LibraryTitleDetail;
      expect(detail.copyList.find((c) => c.id === c1!.id)).toMatchObject({
        state: 'LOST',
        stateNote: 'বাড়িতে হারিয়েছে',
        loan: null,
      });
      const loan = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.libraryLoan.findUniqueOrThrow({ where: { id: out.loan.id } }),
      );
      expect(loan.closedAs).toBe('LOST');
      // Withdrawing: the keeper may not; OWNER/ADMIN may, and only they bring it back.
      const w = await desk().post(`/library/copies/${c2!.id}/state`, {
        state: 'WITHDRAWN',
        updatedAt: c2!.updatedAt,
      });
      expect(w.status).toBe(403);
      detail = (
        await admin()
          .post(`/library/copies/${c2!.id}/state`, { state: 'WITHDRAWN', updatedAt: c2!.updatedAt })
          .expect(200)
      ).body as LibraryTitleDetail;
      expect(detail.copies).toBe(1);
      const same = await admin().post(`/library/copies/${c2!.id}/state`, {
        state: 'WITHDRAWN',
        updatedAt: detail.copyList.find((c) => c.id === c2!.id)!.updatedAt,
      });
      expect(same.body.code).toBe('SAME_STATE');
      expect((await audits(c1!.id)).map((a) => a.newValues)).toEqual([
        expect.objectContaining({ state: 'LOST' }),
      ]);
    });

    it('the loans table keeps its history: the app may not delete a loan', async () => {
      const denied = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.$executeRawUnsafe('DELETE FROM public.library_loans').then(
          () => 'deleted',
          (e: Error) => e.message,
        ),
      );
      expect(denied).toMatch(/permission denied/);
    });
  });

  describe('members, the overdue list and the home page', () => {
    it('finds members by name, student number or roll, in Bangla digits too', async () => {
      const byCode = (
        await desk()
          .get(`/library/members?q=${encodeURIComponent(bn(pupils[1]!.code))}`)
          .expect(200)
      ).body as LibraryMemberHit[];
      expect(byCode.map((m) => m.id)).toEqual([pupils[1]!.id]);
      expect(byCode[0]).toMatchObject({ openLoans: 2, overdueLoans: 0 });
      const byRoll = (
        await desk()
          .get(`/library/members?classLevelId=${s.class6}&sectionId=${sectionId}&roll=${bn('3')}`)
          .expect(200)
      ).body as LibraryMemberHit[];
      expect(byRoll.map((m) => m.id)).toEqual([pupils[2]!.id]);
      const staff = (await desk().get('/library/members?q=Borrowing').expect(200))
        .body as LibraryMemberHit[];
      expect(staff.map((m) => [m.kind, m.id])).toEqual([['STAFF', lender.userId]]);
      expect(staff[0]!.roles).toEqual(['TEACHER']);
      await teacher().get('/library/members?q=Borrowing').expect(403);
      // The desk's class and section filters: this year's sections only.
      const classes = (await desk().get('/library/classes').expect(200))
        .body as LibraryClassOption[];
      expect(classes.find((c) => c.id === s.class6)?.sections).toEqual([
        { id: sectionId, name: 'ক' },
      ]);
      await teacher().get('/library/classes').expect(403);

      const page = (await desk().get(`/library/members/students/${pupils[0]!.id}`).expect(200))
        .body as LibraryMemberDetail;
      expect(page).toMatchObject({
        active: true,
        maxLoans: 2,
        loanDays: 14,
        guardianPhone,
        openLoans: 1,
      });
      expect(page.history.map((l) => l.closedAs)).toEqual(['LOST']);
      const teacherPage = (await desk().get(`/library/members/staff/${lender.userId}`).expect(200))
        .body as LibraryMemberDetail;
      expect(teacherPage).toMatchObject({ kind: 'STAFF', maxLoans: 5, loanDays: 30 });
      expect(teacherPage.history).toHaveLength(1);
    });

    it('the overdue list: days late, the guardian’s phone, filters, CSV and print', async () => {
      // Pupil 0 borrows from 30 days back (OWNER/ADMIN may: they decide).
      const t = await newTitle({ title: 'গোয়েন্দা গল্প', copies: 1 });
      await issue(
        {
          accessionNo: t.copyList[0]!.accessionNo,
          member: student(0),
          issuedOn: addDays(today, -30),
          override: true,
        },
        admin(),
      ).expect(201);
      const list = (await desk().get('/library/overdue').expect(200)).body as LibraryOverdue;
      expect(list.truncated).toBe(false);
      expect(list.rows.map((r) => [r.member.id, r.daysOverdue])).toEqual([[pupils[0]!.id, 16]]);
      expect(list.rows[0]).toMatchObject({ guardianPhone, title: { title: 'গোয়েন্দা গল্প' } });
      const staffOnly = (await desk().get('/library/overdue?kind=STAFF').expect(200))
        .body as LibraryOverdue;
      expect(staffOnly.rows).toEqual([]);
      const inClass = (
        await desk()
          .get(`/library/overdue?classLevelId=${s.class6}&sectionId=${sectionId}`)
          .expect(200)
      ).body as LibraryOverdue;
      expect(inClass.rows).toHaveLength(1);
      const otherClass = (await desk().get(`/library/overdue?classLevelId=${s.class7}`).expect(200))
        .body as LibraryOverdue;
      expect(otherClass.rows).toEqual([]);
      await teacher().get('/library/overdue').expect(403);

      const csv = await desk().get('/library/overdue.csv?locale=en').expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      const lines = csv.text
        .replace(/^\uFEFF/, '')
        .trim()
        .split('\r\n');
      expect(lines[0]).toBe(
        'Days overdue,Due,Member,Kind,Student no.,Class,Section,Roll,Guardian phone,Book,Accession no.,Issued',
      );
      expect(lines[1]).toContain(`16,${addDays(today, -16)},Pupil 0,Student,${pupils[0]!.code}`);
      expect(lines[1]).toContain(`,${formatBdPhone(guardianPhone)},`);
    });

    it('a formula in a title is not a formula in the CSV', async () => {
      const t = await newTitle({ title: '=HYPERLINK("x")', copies: 1 });
      await issue(
        {
          accessionNo: t.copyList[0]!.accessionNo,
          member: { kind: 'STAFF', id: keeper.userId },
          issuedOn: addDays(today, -45),
          override: true,
        },
        admin(),
      ).expect(201);
      const csv = await desk().get('/library/overdue.csv').expect(200);
      expect(csv.text).toContain(`"'=HYPERLINK(""x"")"`);
      expect(csv.text.split('\r\n')[0]).toContain('দিন দেরি');
    });

    it('the home page counts copies by state, late and due today, and shows the latest', async () => {
      const sum = (await desk().get('/library/summary').expect(200)).body as LibrarySummary;
      const copies = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.libraryCopy.groupBy({ by: ['state'], _count: { _all: true } }),
      );
      for (const g of copies) expect(sum.byState[g.state]).toBe(g._count._all);
      expect(sum.copies).toBe(
        copies.filter((g) => g.state !== 'WITHDRAWN').reduce((n, g) => n + g._count._all, 0),
      );
      expect(sum.overdue).toBe(2);
      expect(sum.dueToday).toBe(0);
      expect(sum.recent.length).toBeGreaterThan(5);
      expect(sum.recent[0]!.at >= sum.recent[1]!.at).toBe(true);
      expect(sum.recent.some((a) => a.kind === 'LOST')).toBe(true);
      expect(sum.recent.some((a) => a.kind === 'RETURNED')).toBe(true);

      const most = (await desk().get('/library/most-borrowed').expect(200))
        .body as LibraryMostBorrowed;
      expect(most.to).toBe(today);
      expect(most.from).toBe(addDays(today, -29));
      expect(most.rows[0]!.title.title).toBe('আম আঁটির ভেঁপু');
      const tooLong = await desk().get(`/library/most-borrowed?from=${addDays(today, -400)}`);
      expect(tooLong.status).toBe(400);
    });
  });

  describe('members who left, dates, races and who sees what', () => {
    /** A new pupil in class 6 ক this year, with a roll of their own. */
    let nextRoll = 10;
    const newPupil = async (nameBn: string) => {
      const roll = nextRoll++;
      const id = await withTenant(h.prisma, s.tenantId, async (tx) => {
        const st = await tx.student.create({
          data: { tenantId: s.tenantId, studentCode: `LIB-${s.year}-${roll}`, nameBn },
        });
        await tx.enrolment.create({
          data: {
            tenantId: s.tenantId,
            studentId: st.id,
            academicYearId: s.yearId,
            classLevelId: s.class6,
            sectionId: s.sectionThisYear,
            roll,
          },
        });
        return st.id;
      });
      return { kind: 'STUDENT', id };
    };
    it('renewing needs a member who still belongs: one who left only returns the book or loses it', async () => {
      const t = await newTitle({ title: 'সঞ্চয়িতা', copies: 2 });
      const [a, b] = t.copyList;
      const pupil = await newPupil('রিয়া সরকার');
      const hers = (await issue({ accessionNo: a!.accessionNo, member: pupil }).expect(201))
        .body as LibraryLoanResult;
      await admin().post(`/students/${pupil.id}/deactivate`).expect(200);
      const refused = await desk().post(`/library/loans/${hers.loan.id}/renew`);
      expect(refused.status).toBe(422);
      expect(refused.body.code).toBe('MEMBER_NOT_ACTIVE');
      // Not even with an OWNER/ADMIN's override.
      const overridden = await admin().post(`/library/loans/${hers.loan.id}/renew`, {
        override: true,
      });
      expect(overridden.status).toBe(422);
      expect(overridden.body.code).toBe('MEMBER_NOT_ACTIVE');
      await desk().post(`/library/loans/${hers.loan.id}/return`).expect(200);

      const leaving = await addMember(h, s.tenantId, {
        roles: ['TEACHER'],
        name: 'Leaving Teacher',
      });
      const his = (
        await issue({
          accessionNo: b!.accessionNo,
          member: { kind: 'STAFF', id: leaving.userId },
        }).expect(201)
      ).body as LibraryLoanResult;
      await admin().post(`/staff/${leaving.userId}/deactivate`).expect(200);
      const staffRefused = await desk().post(`/library/loans/${his.loan.id}/renew`);
      expect(staffRefused.status).toBe(422);
      expect(staffRefused.body.code).toBe('MEMBER_NOT_ACTIVE');
      const copy = (await titleOf(t.id)).copyList.find((c) => c.id === b!.id)!;
      await desk()
        .post(`/library/copies/${b!.id}/state`, { state: 'LOST', updatedAt: copy.updatedAt })
        .expect(200);
      const loans = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.libraryLoan.findMany({
          where: { id: { in: [hers.loan.id, his.loan.id] } },
          select: { renewals: true, closedAs: true },
        }),
      );
      expect(loans.map((l) => [l.renewals, l.closedAs]).sort()).toEqual([
        [0, 'LOST'],
        [0, 'RETURNED'],
      ]);
    });

    it('a back-dated issue may not start before the copy came back from its last loan', async () => {
      const t = await newTitle({ title: 'গীতাঞ্জলি', copies: 1 });
      const no = t.copyList[0]!.accessionNo;
      const reader = await addMember(h, s.tenantId, {
        roles: ['TEACHER'],
        name: 'Reading Teacher',
      });
      const member = { kind: 'STAFF', id: reader.userId };
      await issue({ accessionNo: no, member, issuedOn: addDays(today, -10) }).expect(201);
      // Back today: a loan from 3 days ago would overlap the one just closed.
      await desk().post('/library/loans/return', { accessionNo: no }).expect(200);
      const overlap = await issue({ accessionNo: no, member, issuedOn: addDays(today, -3) });
      expect(overlap.status).toBe(422);
      expect(overlap.body).toMatchObject({
        code: 'ISSUE_DATE',
        field: 'issuedOn',
        returnedOn: today,
      });
      // From the day it came back on, it may.
      const again = (await issue({ accessionNo: no, member, issuedOn: today }).expect(201))
        .body as LibraryLoanResult;
      expect(again.loan.issuedOn).toBe(today);
      await desk().post('/library/loans/return', { accessionNo: no }).expect(200);
    });

    it('two copies at once to a member one below the limit: exactly one is issued', async () => {
      const t = await newTitle({ title: 'শিশু ভোলানাথ', copies: 3 });
      const [a, b, c] = t.copyList.map((x) => x.accessionNo);
      const pupil = await newPupil('মিম আক্তার');
      await issue({ accessionNo: a, member: pupil }).expect(201);
      const both = await Promise.all([
        issue({ accessionNo: b, member: pupil }),
        issue({ accessionNo: c, member: pupil }),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(both.find((r) => r.status === 409)!.body.code).toBe('LOAN_LIMIT');
      const open = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.libraryLoan.count({ where: { studentId: pupil.id, closedAt: null } }),
      );
      expect(open).toBe(2);
    });

    it('two batches of copies at once take distinct numbers; one typed number twice at once: one 409', async () => {
      const t = await newTitle({ title: 'ছড়ার বই' });
      const batches = await Promise.all([
        desk().post(`/library/titles/${t.id}/copies`, { count: 5 }),
        desk().post(`/library/titles/${t.id}/copies`, { count: 5 }),
      ]);
      expect(batches.map((r) => r.status)).toEqual([201, 201]);
      const numbers = (await titleOf(t.id)).copyList.map((c) => c.accessionNo);
      expect(numbers).toHaveLength(10);
      expect(new Set(numbers).size).toBe(10);

      const typed = await Promise.all([
        desk().post(`/library/titles/${t.id}/copies`, { accessionNos: ['RACE-1'] }),
        desk().post(`/library/titles/${t.id}/copies`, { accessionNos: ['RACE-1'] }),
      ]);
      expect(typed.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(typed.find((r) => r.status === 409)!.body.code).toBe('ACCESSION_TAKEN');
      expect((await titleOf(t.id)).copyList).toHaveLength(11);
    });

    it('a keeper whose staff membership is deactivated is refused', async () => {
      const m = await addMember(h, s.tenantId, { roles: ['STAFF'], name: 'Leaving Keeper' });
      const token = (await otpLogin(h, m.phone)).accessToken;
      await admin().post('/library/keepers', { userId: m.userId }).expect(201);
      await api(h, token).get('/library/summary').expect(200);
      await admin().post(`/staff/${m.userId}/deactivate`).expect(200);
      expect((await api(h, token).get('/library/summary')).status).toBe(403);
      const scan = await api(h, token).post('/library/loans/return', { accessionNo: 'L-000001' });
      expect(scan.status).toBe(403);
      // L-000001 is still out with its borrower.
      const lookup = (await desk().get('/library/copies/lookup?accessionNo=L-000001').expect(200))
        .body as LibraryCopyLookup;
      expect(lookup.state).toBe('ON_LOAN');
    });

    it('a typed number is at most 18 characters, so its bars still print on a label (422)', async () => {
      const t = await newTitle({ title: 'পুরোনো লেবেল' });
      const long = 'OLD-REGISTER-12345'; // 18
      const tooLong = `${long}6`; // 19
      const refused = await desk().post(`/library/titles/${t.id}/copies`, {
        accessionNos: ['OLD-1', tooLong],
      });
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({
        code: 'ACCESSION_TOO_LONG',
        field: 'accessionNos',
        accessionNos: [tooLong],
        max: 18,
      });
      const newOne = await admin().post('/library/titles', {
        title: 'লম্বা নম্বরের বই',
        accessionNos: [tooLong],
      });
      expect(newOne.status).toBe(422);
      expect(newOne.body.code).toBe('ACCESSION_TOO_LONG');
      const titles = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.libraryTitle.count({ where: { title: 'লম্বা নম্বরের বই' } }),
      );
      expect(titles).toBe(0);
      const added = (
        await desk()
          .post(`/library/titles/${t.id}/copies`, { accessionNos: [long] })
          .expect(201)
      ).body as LibraryTitleDetail;
      expect(added.copyList.map((c) => c.accessionNo)).toEqual([long]);
      // Scanning a longer number is still a lookup (up to 30), not a bad request: none has it.
      await desk()
        .get(`/library/copies/lookup?accessionNo=${tooLong}`)
        .expect(404)
        .expect((r) => expect(r.body.code).toBe('COPY_NOT_FOUND'));
    });

    it('a copy’s damaged or lost note is the desk’s business, like who holds it', async () => {
      const t = await newTitle({ title: 'ছেঁড়া পাতার বই', copies: 1 });
      const c = t.copyList[0]!;
      await desk()
        .post(`/library/copies/${c.id}/state`, {
          state: 'DAMAGED',
          note: 'পাতা ছেঁড়া',
          updatedAt: c.updatedAt,
        })
        .expect(200);
      const forDesk = (await desk().get(`/library/titles/${t.id}`).expect(200))
        .body as LibraryTitleDetail;
      expect(forDesk.copyList[0]).toMatchObject({ state: 'DAMAGED', stateNote: 'পাতা ছেঁড়া' });
      const forTeacher = (await teacher().get(`/library/titles/${t.id}`).expect(200))
        .body as LibraryTitleDetail;
      expect(forTeacher.copyList[0]).toMatchObject({ state: 'DAMAGED', stateNote: null });
    });

    it('the overdue CSV calls class, section and roll what the institute calls them', async () => {
      await admin()
        .put('/setup/labels', {
          labels: [
            { key: 'section', bn: 'ব্যাচ', en: 'Batch' },
            { key: 'roll', bn: 'আইডি', en: 'ID' },
          ],
        })
        .expect(200);
      const en = await desk().get('/library/overdue.csv?locale=en').expect(200);
      expect(en.text.replace(/^\uFEFF/, '').split('\r\n')[0]).toBe(
        'Days overdue,Due,Member,Kind,Student no.,Class,Batch,ID,Guardian phone,Book,Accession no.,Issued',
      );
      const bnCsv = await desk().get('/library/overdue.csv?locale=bn').expect(200);
      expect(bnCsv.text.split('\r\n')[0]).toContain(',শ্রেণি,ব্যাচ,আইডি,');
    });
  });

  describe('institutes apart', () => {
    it('another institute sees none of this one’s books, copies, members or loans', async () => {
      const mine = (await admin().get('/library/titles').expect(200)).body as LibraryTitlesPage;
      const theirs = api(h, other.tokens.admin);
      await theirs.get(`/library/titles/${mine.items[0]!.id}`).expect(404);
      // Their L-000001 is their own copy, on their shelf; our L-000002 is not theirs.
      const scan = (await theirs.get('/library/copies/lookup?accessionNo=L-000001').expect(200))
        .body as LibraryCopyLookup;
      expect(scan.loan).toBeNull();
      expect(scan.id).not.toBe(
        (
          (await desk().get('/library/copies/lookup?accessionNo=L-000001').expect(200))
            .body as LibraryCopyLookup
        ).id,
      );
      await theirs.get('/library/copies/lookup?accessionNo=L-000002').expect(404);
      await theirs
        .post('/library/loans', { accessionNo: 'L-000001', member: student(0) })
        .expect(404);
      await theirs.get(`/library/members/students/${pupils[0]!.id}`).expect(404);
      expect(
        ((await theirs.get('/library/overdue').expect(200)).body as LibraryOverdue).rows,
      ).toEqual([]);
    });
  });
});
