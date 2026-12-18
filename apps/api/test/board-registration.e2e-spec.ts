import { withTenant } from '@jantrik/db';
import {
  proposeBoardExamYear,
  type BoardListResponse,
  type BoardRegisterStudentsResponse,
  type BoardYearResponse,
  type ExamBoardsResponse,
  type ExamBoardView,
  type SetupClassLevel,
} from '@jantrik/shared';
import sharp from 'sharp';
import { boardSchool, type BoardSchool } from './support/board-registration.js';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';

// Build program item 7 (docs/plans/board-registration.md): an institute's exam boards (Befaq),
// marhalas and exam years, the markaz and fees per list (information only), registering a class's
// students with gap-free serials, the form's copy, final lists, the logo; OWNER/ADMIN with EXAMS,
// another institute's records 404.

const png = (w: number, h: number) =>
  sharp({
    create: { width: w, height: h, channels: 4, background: { r: 20, g: 90, b: 60, alpha: 1 } },
  })
    .png()
    .toBuffer();

const BEFAQ = {
  nameBn: 'বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ',
  nameEn: 'Befaqul Madarisil Arabia Bangladesh',
  nameAr: 'وفاق المدارس العربية بنغلاديش',
  shortName: 'বেফাক',
  addressBn: 'কাজলা, যাত্রাবাড়ী, ঢাকা',
  addressAr: 'كاجلا، جاترابارى، داكا',
  ilhaqNo: '১২৩৪',
};

describe('board registration', () => {
  let h: Harness;
  let s: BoardSchool;

  beforeAll(async () => {
    h = await createHarness();
    s = await boardSchool(h);
  });

  afterAll(async () => {
    await h.close();
  });

  const audits = (tenantId: string, entity: string, entityId?: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity, ...(entityId ? { entityId } : {}) },
        orderBy: { createdAt: 'asc' },
      }),
    );
  const boards = async (token: string) =>
    (await http(h).get('/exam-boards').set(bearer(token)).expect(200)).body as ExamBoardsResponse;
  const createBoard = async (token: string, body: object = BEFAQ) =>
    (await http(h).post('/exam-boards').set(bearer(token)).send(body).expect(201))
      .body as ExamBoardView;
  /** A board with one marhala (Dawrah's class) and one exam year. */
  const setup = async (
    t: BoardSchool,
    name: string,
    hijriYear = 1448,
  ): Promise<{ board: ExamBoardView; marhala: string; year: string }> => {
    const board = await createBoard(t.admin, { ...BEFAQ, nameBn: name, ilhaqNo: null });
    await http(h)
      .post(`/exam-boards/${board.id}/marhalas`)
      .set(bearer(t.admin))
      .send({ nameBn: 'তাকমীল', nameAr: 'التكميل', classLevelId: t.dawrahClassId })
      .expect(201);
    const withYear = (
      await http(h)
        .post(`/exam-boards/${board.id}/years`)
        .set(bearer(t.admin))
        .send({ hijriYear, gregorianYear: hijriYear + 579 })
        .expect(201)
    ).body as ExamBoardView;
    return { board: withYear, marhala: withYear.marhalas[0]!.id, year: withYear.years[0]!.id };
  };
  const listPath = (year: string, marhala: string) =>
    `/exam-boards/years/${year}/marhalas/${marhala}`;
  const getList = async (token: string, year: string, marhala: string) =>
    (await http(h).get(listPath(year, marhala)).set(bearer(token)).expect(200))
      .body as BoardListResponse;
  const register = (token: string, year: string, marhala: string, studentIds: string[]) =>
    http(h)
      .post(`${listPath(year, marhala)}/candidates`)
      .set(bearer(token))
      .send({ studentIds });
  const serials = (list: BoardListResponse) =>
    list.candidates.map((c) => [c.serialNo, c.studentId] as const);

  describe('access', () => {
    it('OWNER and ADMIN only; teachers, accountants and guardians 403', async () => {
      await http(h).get('/exam-boards').set(bearer(s.owner)).expect(200);
      await http(h).get('/exam-boards').set(bearer(s.admin)).expect(200);
      for (const token of [s.teacher, s.accountant, s.guardian]) {
        await http(h).get('/exam-boards').set(bearer(token)).expect(403);
        await http(h).post('/exam-boards').set(bearer(token)).send(BEFAQ).expect(403);
      }
    });

    it('403 with EXAMS off', async () => {
      const off = await boardSchool(h, { modules: [] });
      await http(h).get('/exam-boards').set(bearer(off.admin)).expect(403);
      await http(h).post('/exam-boards').set(bearer(off.admin)).send(BEFAQ).expect(403);
    });
  });

  describe('boards, marhalas and years', () => {
    it('creates a board in three scripts with the Ilhaq number normalised, and audits it', async () => {
      const board = await createBoard(s.owner, {
        ...BEFAQ,
        nameBn: 'বেফাক (পরীক্ষা ১)',
        ilhaqNo: ' ১২৩৪/kh ',
      });
      expect(board).toMatchObject({
        nameAr: BEFAQ.nameAr,
        addressAr: BEFAQ.addressAr,
        ilhaqNo: '1234/KH',
        logoFileId: null,
        isActive: true,
        marhalas: [],
        years: [],
      });
      const [created] = await audits(s.tenantId, 'exam_board', board.id);
      expect(created).toMatchObject({ action: 'CREATE' });

      // The same name again: 409 DUPLICATE; an English name in the Arabic field: 400.
      const dup = await http(h)
        .post('/exam-boards')
        .set(bearer(s.admin))
        .send({ nameBn: 'বেফাক (পরীক্ষা ১)' })
        .expect(409);
      expect(dup.body).toMatchObject({ code: 'DUPLICATE', field: 'nameBn' });
      await http(h)
        .post('/exam-boards')
        .set(bearer(s.admin))
        .send({ nameBn: 'অন্য', nameAr: 'Befaq' })
        .expect(400);

      const updated = (
        await http(h)
          .patch(`/exam-boards/${board.id}`)
          .set(bearer(s.admin))
          .send({ ilhaqNo: '', isActive: false })
          .expect(200)
      ).body as ExamBoardView;
      expect(updated).toMatchObject({ ilhaqNo: null, isActive: false });
      const [, update] = await audits(s.tenantId, 'exam_board', board.id);
      expect(update).toMatchObject({
        action: 'UPDATE',
        oldValues: { ilhaqNo: '1234/KH', isActive: true },
        newValues: { ilhaqNo: null, isActive: false },
      });
    });

    it('two creates of one name at once: one board, the other 409 DUPLICATE (BR-22)', async () => {
      const name = 'বেফাক (একই নাম)';
      const results = await Promise.all(
        [s.admin, s.owner].map((token) =>
          http(h).post('/exam-boards').set(bearer(token)).send({ nameBn: name }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409)!.body).toMatchObject({
        code: 'DUPLICATE',
        field: 'nameBn',
      });
      expect((await boards(s.admin)).boards.filter((b) => b.nameBn === name)).toHaveLength(1);
    });

    it('proposes the exam year and keeps one year per Hijri year', async () => {
      const res = await boards(s.admin);
      expect(res.proposedYear).toEqual(proposeBoardExamYear(testToday(h), 0));
      const { board } = await setup(s, 'বেফাক (বছর)');
      expect(board.years).toEqual([
        expect.objectContaining({ hijriYear: 1448, gregorianYear: 2027, candidateCount: 0 }),
      ]);
    });

    it('refuses a year out of range, a duplicate year and another board class', async () => {
      const { board } = await setup(s, 'বেফাক (সীমা)');
      await http(h)
        .post(`/exam-boards/${board.id}/years`)
        .set(bearer(s.admin))
        .send({ hijriYear: 1448, gregorianYear: 2027 })
        .expect(409);
      await http(h)
        .post(`/exam-boards/${board.id}/years`)
        .set(bearer(s.admin))
        .send({ hijriYear: 1399, gregorianYear: 2027 })
        .expect(400);
      const dupMarhala = await http(h)
        .post(`/exam-boards/${board.id}/marhalas`)
        .set(bearer(s.admin))
        .send({ nameBn: 'তাকমীল' })
        .expect(409);
      expect(dupMarhala.body).toMatchObject({ code: 'DUPLICATE', field: 'nameBn' });
      const other = await boardSchool(h);
      await http(h)
        .post(`/exam-boards/${board.id}/marhalas`)
        .set(bearer(s.admin))
        .send({ nameBn: 'ফযীলত', classLevelId: other.dawrahClassId })
        .expect(404);
    });
  });

  describe('a list', () => {
    it("changes a year's Hijri and Gregorian year (audited) only while no list of it is final (BR-24)", async () => {
      const t = await setup(s, 'বেফাক (বছর বদল)');
      const patchYear = (body: object) =>
        http(h).patch(`/exam-boards/years/${t.year}`).set(bearer(s.admin)).send(body);
      await register(s.admin, t.year, t.marhala, [s.a[0]!]).expect(201);
      const changed = (await patchYear({ hijriYear: 1449, gregorianYear: 2028 }).expect(200))
        .body as ExamBoardView;
      expect(changed.years[0]).toMatchObject({ hijriYear: 1449, gregorianYear: 2028 });
      expect((await audits(s.tenantId, 'board_exam_year', t.year)).at(-1)).toMatchObject({
        action: 'UPDATE',
        oldValues: { hijriYear: 1448, gregorianYear: 2027 },
        newValues: { hijriYear: 1449, gregorianYear: 2028 },
      });
      await http(h)
        .post(`${listPath(t.year, t.marhala)}/finalize`)
        .set(bearer(s.admin))
        .expect(200);
      // The printed forms carry the year: a final list keeps it.
      expect((await patchYear({ hijriYear: 1450 }).expect(409)).body).toMatchObject({
        code: 'YEAR_FINAL',
      });
      await patchYear({ gregorianYear: 2029 }).expect(409);
      // The same values change nothing, so nothing is refused.
      await patchYear({ hijriYear: 1449, gregorianYear: 2028 }).expect(200);
      const year = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.boardExamYear.findUniqueOrThrow({ where: { id: t.year } }),
      );
      expect([year.hijriYear, year.gregorianYear]).toEqual([1449, 2028]);
      // Reopened, it may change again.
      await http(h)
        .post(`${listPath(t.year, t.marhala)}/reopen`)
        .set(bearer(s.admin))
        .expect(200);
      await patchYear({ hijriYear: 1450, gregorianYear: 2029 }).expect(200);
    });

    it('saves the markaz and the fees (information only), creating the list once', async () => {
      const t = await setup(s, 'বেফাক (ফি)');
      const empty = await getList(s.admin, t.year, t.marhala);
      expect(empty.list).toMatchObject({ id: null, registrationFeePaisa: 0, finalizedAt: null });
      expect(empty.institute.name).toBe('নূর মাদ্রাসা');

      const saved = (
        await http(h)
          .put(listPath(t.year, t.marhala))
          .set(bearer(s.admin))
          .send({
            markazNameBn: 'জামিয়া রাহমানিয়া',
            markazNameAr: 'الجامعة الرحمانية',
            markazCode: 'dh-০১',
            registrationFeePaisa: 50_000,
            examFeePaisa: 70_000,
          })
          .expect(200)
      ).body as BoardListResponse;
      expect(saved.list).toMatchObject({ markazCode: 'DH-01', registrationFeePaisa: 50_000 });
      expect(saved.totals).toEqual({
        perCandidatePaisa: 120_000,
        registrationPaisa: 0,
        examPaisa: 0,
        totalPaisa: 0,
      });
      await http(h)
        .put(listPath(t.year, t.marhala))
        .set(bearer(s.admin))
        .send({ registrationFeePaisa: 50_000, examFeePaisa: 80_000 })
        .expect(200);
      const trail = await audits(s.tenantId, 'board_registration_list', saved.list.id!);
      expect(trail.map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
      expect(trail[1]).toMatchObject({
        oldValues: { examFeePaisa: 70_000, markazCode: 'DH-01' },
        newValues: { examFeePaisa: 80_000, markazCode: null },
      });
      await http(h)
        .put(listPath(t.year, t.marhala))
        .set(bearer(s.admin))
        .send({ registrationFeePaisa: 100_000_001, examFeePaisa: 0 })
        .expect(400);
    });

    it("lists a class's active students in roll order, with where they are registered", async () => {
      const t = await setup(s, 'বেফাক (ছাত্র)');
      const q = (extra = '') =>
        http(h)
          .get(`${listPath(t.year, t.marhala)}/students?classLevelId=${s.dawrahClassId}${extra}`)
          .set(bearer(s.admin))
          .expect(200);
      const all = (await q()).body as BoardRegisterStudentsResponse;
      expect(all.students.map((x) => x.id)).toEqual([...s.a, ...s.b]);
      expect(all.students[0]!.placement).toMatchObject({ sectionName: 'ক', rollNo: '1' });
      await register(s.admin, t.year, t.marhala, [s.a[1]!]).expect(201);
      const one = (await q(`&sectionId=${s.sectionA}`)).body as BoardRegisterStudentsResponse;
      expect(one.students.map((x) => x.id)).toEqual(s.a);
      expect(one.students[1]!.registered).toMatchObject({
        serialNo: 1,
        marhala: { nameBn: 'তাকমীল' },
      });
    });

    it('registers with gap-free serials in the order sent and copies the form', async () => {
      const t = await setup(s, 'বেফাক (নিবন্ধন)');
      const first = (await register(s.admin, t.year, t.marhala, [s.a[0]!, s.a[1]!]).expect(201))
        .body as BoardListResponse;
      expect(serials(first)).toEqual([
        [1, s.a[0]],
        [2, s.a[1]],
      ]);
      const c1 = first.candidates[0]!;
      expect(c1).toMatchObject({
        nameBn: 'তালিবুল ইলম 1',
        nameEn: 'Student 1',
        nameAr: null,
        fatherNameBn: 'আব্দুর রহমান',
        motherNameEn: 'Amina Khatun',
        dateOfBirth: '2005-03-04',
        registrationNo: null,
        registeredFrom: { classNameEn: expect.any(String), sectionName: 'ক', rollNo: '1' },
        placement: { sectionName: 'ক', rollNo: '1' },
      });
      // The father from the guardian record when the student record has none.
      expect(first.candidates[1]).toMatchObject({ fatherNameBn: 'করিম', fatherNameEn: null });
      // The class at registration stays as it was when the student moves (BR-21).
      const moveTo = (sectionId: string, roll: number) =>
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.enrolment.updateMany({ where: { studentId: s.a[0]! }, data: { sectionId, roll } }),
        );
      await moveTo(s.sectionB, 7);
      const moved = await getList(s.admin, t.year, t.marhala);
      expect(moved.candidates[0]).toMatchObject({
        registeredFrom: {
          classNameBn: c1.registeredFrom!.classNameBn,
          sectionName: 'ক',
          rollNo: '1',
        },
        placement: { sectionName: 'খ', rollNo: '7' },
      });
      await moveTo(s.sectionA, 1);
      const next = (await register(s.owner, t.year, t.marhala, [s.b[0]!, s.a[2]!]).expect(201))
        .body as BoardListResponse;
      expect(next.candidates.map((c) => c.serialNo)).toEqual([1, 2, 3, 4]);
      expect(next.candidates.slice(2).map((c) => c.studentId)).toEqual([s.b[0], s.a[2]]);
      const created = await audits(s.tenantId, 'board_candidate', next.candidates[3]!.id);
      expect(created[0]).toMatchObject({
        action: 'CREATE',
        newValues: { serialNo: 4, studentId: s.a[2] },
      });
    });

    it('refuses a second registration in the year, a leaver and another institute student', async () => {
      const t = await setup(s, 'বেফাক (নিষেধ)');
      const fazilat = (
        await http(h)
          .post(`/exam-boards/${t.board.id}/marhalas`)
          .set(bearer(s.admin))
          .send({ nameBn: 'ফযীলত', classLevelId: s.mishkatClassId })
          .expect(201)
      ).body as ExamBoardView;
      const fazilatId = fazilat.marhalas.find((m) => m.nameBn === 'ফযীলত')!.id;
      await register(s.admin, t.year, t.marhala, [s.a[0]!]).expect(201);
      const again = await register(s.admin, t.year, fazilatId, [s.mishkat[0]!, s.a[0]!]).expect(
        409,
      );
      expect(again.body).toMatchObject({ code: 'ALREADY_REGISTERED', studentIds: [s.a[0]] });
      const left = await register(s.admin, t.year, t.marhala, [s.leaver]).expect(422);
      expect(left.body).toMatchObject({ code: 'NOT_ACTIVE', studentIds: [s.leaver] });
      const other = await boardSchool(h);
      await register(s.admin, t.year, t.marhala, [other.a[0]!]).expect(404);
      // Nothing of the refused requests stayed.
      expect(serials(await getList(s.admin, t.year, t.marhala))).toEqual([[1, s.a[0]]]);
      // A deactivated marhala takes no one.
      await http(h)
        .patch(`/exam-boards/marhalas/${fazilatId}`)
        .set(bearer(s.admin))
        .send({ isActive: false })
        .expect(200);
      const inactive = await register(s.admin, t.year, fazilatId, [s.mishkat[0]!]).expect(409);
      expect(inactive.body).toMatchObject({ code: 'INACTIVE' });
    });

    it('takes the Arabic names from an earlier candidacy (another board), never writing back', async () => {
      const earlier = await setup(s, 'বেফাক (আগের)', 1447);
      const old = (
        await register(s.admin, earlier.year, earlier.marhala, [s.mishkat[1]!]).expect(201)
      ).body as BoardListResponse;
      await http(h)
        .patch(`/exam-boards/candidates/${old.candidates[0]!.id}`)
        .set(bearer(s.admin))
        .send({ nameAr: 'عبد الله', fatherNameAr: 'عبد الرحمن' })
        .expect(200);
      const now = await setup(s, 'হাইআতুল উলইয়া (পরীক্ষা)');
      const copied = (await register(s.admin, now.year, now.marhala, [s.mishkat[1]!]).expect(201))
        .body as BoardListResponse;
      expect(copied.candidates[0]).toMatchObject({
        nameAr: 'عبد الله',
        fatherNameAr: 'عبد الرحمن',
        motherNameAr: null,
      });
      const student = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.findUniqueOrThrow({ where: { id: s.mishkat[1]! } }),
      );
      expect(student.nameBn).toBe('তালিবুল ইলম 2');
    });

    it('reorders the whole list (draft), closes a gap on removal, and refuses a stale order', async () => {
      const t = await setup(s, 'বেফাক (ক্রম)');
      const list = (await register(s.admin, t.year, t.marhala, [...s.a, s.b[0]!]).expect(201))
        .body as BoardListResponse;
      const ids = list.candidates.map((c) => c.id);
      const reversed = (
        await http(h)
          .put(`${listPath(t.year, t.marhala)}/order`)
          .set(bearer(s.admin))
          .send({ candidateIds: [...ids].reverse(), expectedIds: ids })
          .expect(200)
      ).body as BoardListResponse;
      expect(reversed.candidates.map((c) => c.id)).toEqual([...ids].reverse());
      expect(reversed.candidates.map((c) => c.serialNo)).toEqual([1, 2, 3, 4]);
      const [order] = await audits(s.tenantId, 'board_registration_list', list.list.id!).then((r) =>
        r.filter((a) => a.action === 'UPDATE'),
      );
      expect(order).toMatchObject({
        action: 'UPDATE',
        oldValues: { order: ids },
        newValues: { order: [...ids].reverse() },
      });
      const reorder = (body: object) =>
        http(h)
          .put(`${listPath(t.year, t.marhala)}/order`)
          .set(bearer(s.admin))
          .send(body);
      // A list missing one, and an order made from the list as it was before the reversal: the
      // stale one does not win (BR-23).
      for (const body of [
        { candidateIds: ids.slice(1), expectedIds: ids.slice(1) },
        { candidateIds: [ids[1], ids[0], ids[2], ids[3]], expectedIds: ids },
      ]) {
        expect((await reorder(body).expect(409)).body).toMatchObject({ code: 'LIST_CHANGED' });
      }
      await reorder({ candidateIds: ids }).expect(400);
      expect((await getList(s.admin, t.year, t.marhala)).candidates.map((c) => c.id)).toEqual(
        [...ids].reverse(),
      );

      // Remove serial 2 (ids[2] after the reversal): 3 and 4 move up.
      const removed = (
        await http(h).delete(`/exam-boards/candidates/${ids[2]}`).set(bearer(s.admin)).expect(200)
      ).body as BoardListResponse;
      expect(removed.candidates.map((c) => [c.serialNo, c.id])).toEqual([
        [1, ids[3]],
        [2, ids[1]],
        [3, ids[0]],
      ]);
      const [gone] = await audits(s.tenantId, 'board_candidate', ids[2]).then((r) =>
        r.filter((a) => a.action === 'DELETE'),
      );
      expect(gone).toMatchObject({ oldValues: { serialNo: 2 } });
    });

    it('a final list keeps its serials and members; the form and registration numbers stay editable', async () => {
      const t = await setup(s, 'বেফাক (চূড়ান্ত)');
      const emptyFinal = await http(h)
        .post(`${listPath(t.year, t.marhala)}/finalize`)
        .set(bearer(s.admin))
        .expect(422);
      expect(emptyFinal.body).toMatchObject({ code: 'EMPTY_LIST' });
      const list = (await register(s.admin, t.year, t.marhala, [s.a[0]!, s.a[1]!]).expect(201))
        .body as BoardListResponse;
      const [c1, c2] = list.candidates;
      const final = (
        await http(h)
          .post(`${listPath(t.year, t.marhala)}/finalize`)
          .set(bearer(s.owner))
          .expect(200)
      ).body as BoardListResponse;
      expect(final.list.finalizedAt).not.toBeNull();
      expect(final.list.finalizedBy).toMatchObject({ name: 'OWNER' });

      expect(
        (await register(s.admin, t.year, t.marhala, [s.a[2]!]).expect(409)).body,
      ).toMatchObject({ code: 'LIST_FINAL' });
      await http(h)
        .put(`${listPath(t.year, t.marhala)}/order`)
        .set(bearer(s.admin))
        .send({ candidateIds: [c2!.id, c1!.id], expectedIds: [c1!.id, c2!.id] })
        .expect(409);
      await http(h).delete(`/exam-boards/candidates/${c1!.id}`).set(bearer(s.admin)).expect(409);

      const edited = (
        await http(h)
          .patch(`/exam-boards/candidates/${c1!.id}`)
          .set(bearer(s.admin))
          .send({ registrationNo: 'b-১২৩', nameAr: 'محمد', dateOfBirth: '২০০৫-০৩-০৫' })
          .expect(200)
      ).body as BoardListResponse;
      expect(edited.candidates[0]).toMatchObject({
        registrationNo: 'B-123',
        nameAr: 'محمد',
        dateOfBirth: '2005-03-05',
      });
      const dup = await http(h)
        .patch(`/exam-boards/candidates/${c2!.id}`)
        .set(bearer(s.admin))
        .send({ registrationNo: 'B-123' })
        .expect(409);
      expect(dup.body).toMatchObject({ code: 'DUPLICATE', field: 'registrationNo' });
      const [edit] = await audits(s.tenantId, 'board_candidate', c1!.id).then((r) =>
        r.filter((a) => a.action === 'UPDATE'),
      );
      expect(edit).toMatchObject({
        oldValues: { registrationNo: null, nameAr: null, dateOfBirth: '2005-03-04' },
        newValues: { registrationNo: 'B-123', nameAr: 'محمد', dateOfBirth: '2005-03-05' },
      });

      const reopened = (
        await http(h)
          .post(`${listPath(t.year, t.marhala)}/reopen`)
          .set(bearer(s.admin))
          .expect(200)
      ).body as BoardListResponse;
      expect(reopened.list).toMatchObject({ finalizedAt: null, finalizedBy: null });
      await register(s.admin, t.year, t.marhala, [s.a[2]!]).expect(201);
      const trail = await audits(s.tenantId, 'board_registration_list', list.list.id!);
      expect(trail.map((a) => a.newValues)).toEqual([
        { examYearId: t.year, marhalaId: t.marhala },
        expect.objectContaining({ candidates: 2 }),
        { finalizedAt: null },
      ]);
    });

    it('the year shows each marhala list with its total and the year total', async () => {
      const t = await setup(s, 'বেফাক (মোট)');
      await http(h)
        .put(listPath(t.year, t.marhala))
        .set(bearer(s.admin))
        .send({ registrationFeePaisa: 50_000, examFeePaisa: 25_050 })
        .expect(200);
      await register(s.admin, t.year, t.marhala, [s.a[0]!, s.a[1]!, s.a[2]!]).expect(201);
      await http(h)
        .post(`/exam-boards/${t.board.id}/marhalas`)
        .set(bearer(s.admin))
        .send({ nameBn: 'ফযীলত', sortOrder: 5 })
        .expect(201);
      const year = (
        await http(h).get(`/exam-boards/years/${t.year}`).set(bearer(s.admin)).expect(200)
      ).body as BoardYearResponse;
      expect(
        year.lists.map((l) => [l.marhala.nameBn, l.candidateCount, l.totals.totalPaisa]),
      ).toEqual([
        ['তাকমীল', 3, 225_150],
        ['ফযীলত', 0, 0],
      ]);
      expect(year.total).toEqual({ candidateCount: 3, totalPaisa: 225_150 });
      expect(year.board.nameBn).toBe('বেফাক (মোট)');
    });
  });

  describe('concurrency', () => {
    it('concurrent registrations get distinct gap-free serials', async () => {
      const t = await setup(s, 'বেফাক (একসাথে)');
      const results = await Promise.all(
        [...s.a, s.b[0]!].map((id) => register(s.admin, t.year, t.marhala, [id])),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      const list = await getList(s.admin, t.year, t.marhala);
      expect(list.candidates.map((c) => c.serialNo)).toEqual([1, 2, 3, 4]);
      expect(new Set(list.candidates.map((c) => c.studentId))).toEqual(new Set([...s.a, s.b[0]]));
    });

    it('a removal racing a registration: both done, the serials gap-free', async () => {
      const t = await setup(s, 'বেফাক (সরানো)');
      const list = (await register(s.admin, t.year, t.marhala, [s.a[0]!, s.a[1]!]).expect(201))
        .body as BoardListResponse;
      const results = await Promise.all([
        http(h).delete(`/exam-boards/candidates/${list.candidates[0]!.id}`).set(bearer(s.admin)),
        register(s.owner, t.year, t.marhala, [s.a[2]!, s.b[0]!]),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 201]);
      const after = await getList(s.admin, t.year, t.marhala);
      expect(after.candidates.map((c) => c.serialNo)).toEqual([1, 2, 3]);
      expect(new Set(after.candidates.map((c) => c.studentId))).toEqual(
        new Set([s.a[1], s.a[2], s.b[0]]),
      );
    });

    it('one registration per student and year, also when two marhalas race', async () => {
      const t = await setup(s, 'বেফাক (দৌড়)');
      const other = (
        await http(h)
          .post(`/exam-boards/${t.board.id}/marhalas`)
          .set(bearer(s.admin))
          .send({ nameBn: 'ফযীলত' })
          .expect(201)
      ).body as ExamBoardView;
      const fazilat = other.marhalas.find((m) => m.nameBn === 'ফযীলত')!.id;
      const results = await Promise.all([
        register(s.admin, t.year, t.marhala, [s.a[0]!]),
        register(s.owner, t.year, fazilat, [s.a[0]!]),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const count = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.boardCandidate.count({ where: { examYearId: t.year, studentId: s.a[0]! } }),
      );
      expect(count).toBe(1);
    });
  });

  describe('deleting', () => {
    it('refuses what is in use and removes what is not (BR-14)', async () => {
      const t = await setup(s, 'বেফাক (মুছা)');
      await http(h)
        .put(listPath(t.year, t.marhala))
        .set(bearer(s.admin))
        .send({ registrationFeePaisa: 1_000, examFeePaisa: 0 })
        .expect(200);
      const list = (await register(s.admin, t.year, t.marhala, [s.a[0]!]).expect(201))
        .body as BoardListResponse;
      const inUse = async (path: string) =>
        expect((await http(h).delete(path).set(bearer(s.admin)).expect(409)).body).toMatchObject({
          code: 'IN_USE',
        });
      await inUse(`/exam-boards/${t.board.id}`);
      await inUse(`/exam-boards/marhalas/${t.marhala}`);
      await inUse(`/exam-boards/years/${t.year}`);

      // Without candidates the year goes, its list (markaz and fees) with it; then the marhala and
      // the board.
      await http(h)
        .delete(`/exam-boards/candidates/${list.candidates[0]!.id}`)
        .set(bearer(s.admin))
        .expect(200);
      const noYear = (
        await http(h).delete(`/exam-boards/years/${t.year}`).set(bearer(s.admin)).expect(200)
      ).body as ExamBoardView;
      expect(noYear.years).toEqual([]);
      const lists = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.boardRegistrationList.count({ where: { examYearId: t.year } }),
      );
      expect(lists).toBe(0);
      await http(h).delete(`/exam-boards/${t.board.id}`).set(bearer(s.admin)).expect(204);
      expect((await boards(s.admin)).boards.some((b) => b.id === t.board.id)).toBe(false);
      const trail = await audits(s.tenantId, 'board_exam_year', t.year);
      expect(trail.at(-1)).toMatchObject({
        action: 'DELETE',
        oldValues: {
          hijriYear: 1448,
          lists: [expect.objectContaining({ registrationFeePaisa: 1_000 })],
        },
      });
    });
  });

  describe('a class a marhala names', () => {
    it('cannot be deleted: 409 IN_USE, its marhalas counted in its usage', async () => {
      const cl = (
        await http(h)
          .post('/setup/class-levels')
          .set(bearer(s.admin))
          .send({ code: 'IFTA', nameBn: 'ইফতা', nameEn: 'Ifta' })
          .expect(201)
      ).body as SetupClassLevel;
      const board = await createBoard(s.admin, { nameBn: 'বেফাক (জামাত)' });
      await http(h)
        .post(`/exam-boards/${board.id}/marhalas`)
        .set(bearer(s.admin))
        .send({ nameBn: 'ইফতা', classLevelId: cl.id })
        .expect(201);
      const refused = await http(h)
        .delete(`/setup/class-levels/${cl.id}`)
        .set(bearer(s.admin))
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'IN_USE', usage: { boardMarhalas: 1 } });
      const listed = (await http(h).get('/setup/class-levels').set(bearer(s.admin)).expect(200))
        .body as SetupClassLevel[];
      expect(listed.find((c) => c.id === cl.id)!.usage).toEqual({
        sections: 0,
        subjects: 0,
        enrolments: 0,
        boardMarhalas: 1,
        admissionLeads: 0,
      });
    });
  });

  describe('the logo', () => {
    it('is stored through the image pipeline, replaced and removed', async () => {
      const board = await createBoard(s.admin, { nameBn: 'বেফাক (লোগো)' });
      const upload = (token: string, file: Buffer) =>
        http(h)
          .put(`/exam-boards/${board.id}/logo`)
          .set(bearer(token))
          .attach('file', file, { filename: 'logo.png', contentType: 'image/png' });
      await upload(s.teacher, await png(64, 64)).expect(403);
      const first = (await upload(s.admin, await png(800, 400)).expect(200)).body as ExamBoardView;
      expect(first.logoFileId).toEqual(expect.any(String));
      const image = await http(h)
        .get(`/exam-boards/${board.id}/logo`)
        .set(bearer(s.admin))
        .expect(200);
      expect(image.headers['content-type']).toMatch(/^image\//);
      const second = (await upload(s.owner, await png(300, 300)).expect(200)).body as ExamBoardView;
      expect(second.logoFileId).not.toBe(first.logoFileId);
      const files = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.storedFile.findMany({ where: { id: { in: [first.logoFileId!, second.logoFileId!] } } }),
      );
      expect(files.map((f) => f.id)).toEqual([second.logoFileId]);
      const removed = (
        await http(h).delete(`/exam-boards/${board.id}/logo`).set(bearer(s.admin)).expect(200)
      ).body as ExamBoardView;
      expect(removed.logoFileId).toBeNull();
      await http(h).get(`/exam-boards/${board.id}/logo`).set(bearer(s.admin)).expect(404);
      const trail = await audits(s.tenantId, 'exam_board', board.id);
      expect(trail.map((a) => a.newValues)).toEqual([
        expect.objectContaining({ nameBn: 'বেফাক (লোগো)' }),
        { logoFileId: first.logoFileId },
        { logoFileId: second.logoFileId },
        { logoFileId: null },
      ]);
    });
  });

  describe('another institute', () => {
    it("sees none of this institute's boards, logos, years, lists, students or candidates (404)", async () => {
      const t = await setup(s, 'বেফাক (গোপন)');
      const list = (await register(s.admin, t.year, t.marhala, [s.a[0]!]).expect(201))
        .body as BoardListResponse;
      const withLogo = (
        await http(h)
          .put(`/exam-boards/${t.board.id}/logo`)
          .set(bearer(s.admin))
          .attach('file', await png(200, 200), { filename: 'logo.png', contentType: 'image/png' })
          .expect(200)
      ).body as ExamBoardView;
      const other = await boardSchool(h);
      expect((await boards(other.admin)).boards).toEqual([]);
      const c = list.candidates[0]!.id;
      const image = await png(64, 64);
      // Built one at a time: a supertest request binds the server when it is created.
      const reqs = [
        () => http(h).patch(`/exam-boards/${t.board.id}`).send({ isActive: false }),
        () => http(h).delete(`/exam-boards/${t.board.id}`),
        () => http(h).get(`/exam-boards/${t.board.id}/logo`),
        () =>
          http(h)
            .put(`/exam-boards/${t.board.id}/logo`)
            .attach('file', image, { filename: 'logo.png', contentType: 'image/png' }),
        () => http(h).delete(`/exam-boards/${t.board.id}/logo`),
        () => http(h).post(`/exam-boards/${t.board.id}/marhalas`).send({ nameBn: 'নতুন' }),
        () =>
          http(h)
            .post(`/exam-boards/${t.board.id}/years`)
            .send({ hijriYear: 1449, gregorianYear: 2028 }),
        () => http(h).patch(`/exam-boards/marhalas/${t.marhala}`).send({ isActive: false }),
        () => http(h).get(`/exam-boards/years/${t.year}`),
        () => http(h).patch(`/exam-boards/years/${t.year}`).send({ gregorianYear: 2028 }),
        () => http(h).delete(`/exam-boards/years/${t.year}`),
        () => http(h).get(listPath(t.year, t.marhala)),
        () =>
          http(h).get(`${listPath(t.year, t.marhala)}/students?classLevelId=${s.dawrahClassId}`),
        () =>
          http(h)
            .put(listPath(t.year, t.marhala))
            .send({ registrationFeePaisa: 0, examFeePaisa: 0 }),
        () =>
          http(h)
            .post(`${listPath(t.year, t.marhala)}/candidates`)
            .send({ studentIds: [other.a[0]] }),
        () =>
          http(h)
            .put(`${listPath(t.year, t.marhala)}/order`)
            .send({ candidateIds: [c], expectedIds: [c] }),
        () => http(h).post(`${listPath(t.year, t.marhala)}/finalize`),
        () => http(h).post(`${listPath(t.year, t.marhala)}/reopen`),
        () => http(h).patch(`/exam-boards/candidates/${c}`).send({ registrationNo: 'X1' }),
        () => http(h).delete(`/exam-boards/candidates/${c}`),
      ];
      for (const r of reqs) await r().set(bearer(other.admin)).expect(404);
      // Nothing changed here.
      const after = await getList(s.admin, t.year, t.marhala);
      expect(after.candidates).toHaveLength(1);
      expect(after.candidates[0]!.registrationNo).toBeNull();
      expect(after.year).toMatchObject({ hijriYear: 1448, gregorianYear: 2027 });
      const [mine] = (await boards(s.admin)).boards.filter((b) => b.id === t.board.id);
      expect(mine!.logoFileId).toBe(withLogo.logoFileId);
    });
  });
});
