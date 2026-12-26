import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Board registration (build program item 7, docs/plans/board-registration.md): forced RLS on
// exam_boards, exam_board_marhalas, board_exam_years, board_registration_lists and
// board_candidates in two institutes; the grants (UPDATE by column, the fixed columns refused);
// the composite keys across institutes and across boards; the logo's kind-bound key; one
// registration per student and year; the serial's deferrable key, also under two concurrent
// transactions; the registration number's partial key; the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;

interface Madrasa {
  tenantId: string;
  classLevelId: string;
  boardId: string;
  marhalaId: string;
  yearId: string;
  listId: string;
  students: string[];
}

describe('board registration RLS', () => {
  let app: PrismaClient;
  let a: Madrasa;
  let b: Madrasa;

  const student = (tx: TenantTx, tenantId: string, n: number) =>
    tx.student.create({
      data: {
        tenantId,
        studentCode: `B-${randomUUID().slice(0, 8)}`,
        nameBn: `তালিবুল ইলম ${n}`,
        nameEn: `Student ${n}`,
      },
    });

  /** A Qawmi madrasa with EXAMS: Befaq, its Takmil marhala, the 1448 year, its list, students. */
  const madrasa = async (): Promise<Madrasa> => {
    const t = await createTenant(app, { instituteTypeKey: 'QAWMI', modules: ['EXAMS'] });
    return withTenant(app, t.id, async (tx) => {
      const dawrah = await tx.classLevel.findFirstOrThrow({ where: { code: 'DAWRAH' } });
      const board = await tx.examBoard.create({
        data: {
          tenantId: t.id,
          nameBn: 'বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ',
          nameAr: 'وفاق المدارس العربية بنغلاديش',
          ilhaqNo: '1234',
        },
      });
      const marhala = await tx.examBoardMarhala.create({
        data: {
          tenantId: t.id,
          boardId: board.id,
          nameBn: 'তাকমীল',
          nameAr: 'مرحلة التكميل',
          classLevelId: dawrah.id,
        },
      });
      const year = await tx.boardExamYear.create({
        data: { tenantId: t.id, boardId: board.id, hijriYear: 1448, gregorianYear: 2027 },
      });
      const list = await tx.boardRegistrationList.create({
        data: {
          tenantId: t.id,
          boardId: board.id,
          examYearId: year.id,
          marhalaId: marhala.id,
          markazNameBn: 'জামিয়া মারকায',
          registrationFeePaisa: 50000,
          examFeePaisa: 70000,
        },
      });
      const students = [];
      for (const n of [1, 2, 3, 4, 5, 6]) students.push((await student(tx, t.id, n)).id);
      return {
        tenantId: t.id,
        classLevelId: dawrah.id,
        boardId: board.id,
        marhalaId: marhala.id,
        yearId: year.id,
        listId: list.id,
        students,
      };
    });
  };

  const candidateData = (
    m: Madrasa,
    over: Partial<Prisma.BoardCandidateUncheckedCreateInput> = {},
  ): Prisma.BoardCandidateUncheckedCreateInput => ({
    tenantId: m.tenantId,
    examYearId: m.yearId,
    listId: m.listId,
    studentId: m.students[0]!,
    serialNo: 1,
    nameBn: 'আব্দুল্লাহ',
    nameAr: 'عبد الله',
    ...over,
  });
  const addCandidate = (
    m: Madrasa,
    over: Partial<Prisma.BoardCandidateUncheckedCreateInput> = {},
  ) =>
    withTenant(app, m.tenantId, (tx) => tx.boardCandidate.create({ data: candidateData(m, over) }));
  const clearCandidates = (m: Madrasa) =>
    withTenant(app, m.tenantId, (tx) => tx.boardCandidate.deleteMany());
  const inTenant = <T>(m: Madrasa, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, m.tenantId, fn);
  const logo = (m: Madrasa, kind: 'LOGO' | 'SEAL' = 'LOGO') =>
    inTenant(m, (tx) => {
      const bytes = new Uint8Array(500).fill(3);
      return tx.storedFile.create({
        data: {
          tenantId: m.tenantId,
          kind,
          mime: 'image/png',
          bytes,
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          width: 100,
          height: 100,
        },
        select: { id: true },
      });
    }).then((f) => f.id);

  beforeAll(async () => {
    app = appClient();
    a = await madrasa();
    b = await madrasa();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('no context sees nothing', async () => {
    await addCandidate(a);
    expect(await app.examBoard.findMany()).toEqual([]);
    expect(await app.examBoardMarhala.findMany()).toEqual([]);
    expect(await app.boardExamYear.findMany()).toEqual([]);
    expect(await app.boardRegistrationList.findMany()).toEqual([]);
    expect(await app.boardCandidate.findMany()).toEqual([]);
    await clearCandidates(a);
  });

  it("another institute sees, changes and writes none of A's rows", async () => {
    await addCandidate(a);
    await inTenant(b, async (tx) => {
      const own = { tenantId: b.tenantId };
      expect(await tx.examBoard.findMany({ where: { id: a.boardId } })).toEqual([]);
      expect(await tx.examBoardMarhala.findMany({ where: { id: a.marhalaId } })).toEqual([]);
      expect(await tx.boardExamYear.findMany({ where: { id: a.yearId } })).toEqual([]);
      expect(await tx.boardRegistrationList.findMany({ where: { id: a.listId } })).toEqual([]);
      expect(await tx.boardCandidate.findMany({ where: { listId: a.listId } })).toEqual([]);
      expect(
        (await tx.examBoard.updateMany({ where: { NOT: own }, data: { ilhaqNo: '9' } })).count,
      ).toBe(0);
      expect(
        (await tx.boardCandidate.updateMany({ where: { NOT: own }, data: { nameBn: 'x' } })).count,
      ).toBe(0);
      expect((await tx.boardCandidate.deleteMany({ where: { NOT: own } })).count).toBe(0);
      expect((await tx.examBoard.deleteMany({ where: { NOT: own } })).count).toBe(0);
    });
    // Rows for institute A written while in B: refused by the policy.
    await expect(
      inTenant(b, (tx) =>
        tx.examBoard.create({ data: { tenantId: a.tenantId, nameBn: 'অন্য বোর্ড' } }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      inTenant(b, (tx) =>
        tx.boardCandidate.create({ data: candidateData(a, { studentId: a.students[1]! }) }),
      ),
    ).rejects.toThrow(RLS);
    // B's own rows naming A's board, marhala, class, year, list or student: the composite keys
    // find nothing.
    await expect(
      inTenant(b, (tx) =>
        tx.examBoardMarhala.create({
          data: { tenantId: b.tenantId, boardId: a.boardId, nameBn: 'ফযীলত' },
        }),
      ),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(b, (tx) =>
        tx.examBoardMarhala.create({
          data: {
            tenantId: b.tenantId,
            boardId: b.boardId,
            nameBn: 'ফযীলত',
            classLevelId: a.classLevelId,
          },
        }),
      ),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(b, (tx) =>
        tx.boardExamYear.create({
          data: { tenantId: b.tenantId, boardId: a.boardId, hijriYear: 1449, gregorianYear: 2028 },
        }),
      ),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(b, (tx) =>
        tx.boardRegistrationList.create({
          data: {
            tenantId: b.tenantId,
            boardId: b.boardId,
            examYearId: b.yearId,
            marhalaId: a.marhalaId,
          },
        }),
      ),
    ).rejects.toThrow(FK);
    await expect(addCandidate(b, { studentId: a.students[0]!, nameBn: 'x' })).rejects.toThrow(FK);
    await expect(addCandidate(b, { listId: a.listId, examYearId: a.yearId })).rejects.toThrow(FK);
    await clearCandidates(a);
  });

  it("a list's year and marhala are of one board; a candidate's year is its list's", async () => {
    // A second board in A, with its own year and marhala.
    const other = await inTenant(a, async (tx) => {
      const board = await tx.examBoard.create({ data: { tenantId: a.tenantId, nameBn: 'হাইআ' } });
      const marhala = await tx.examBoardMarhala.create({
        data: { tenantId: a.tenantId, boardId: board.id, nameBn: 'দাওরা' },
      });
      const year = await tx.boardExamYear.create({
        data: { tenantId: a.tenantId, boardId: board.id, hijriYear: 1448, gregorianYear: 2027 },
      });
      return { board: board.id, marhala: marhala.id, year: year.id };
    });
    const list = (over: Partial<Prisma.BoardRegistrationListUncheckedCreateInput>) =>
      inTenant(a, (tx) =>
        tx.boardRegistrationList.create({
          data: {
            tenantId: a.tenantId,
            boardId: a.boardId,
            examYearId: a.yearId,
            marhalaId: a.marhalaId,
            ...over,
          },
        }),
      );
    // Befaq's year with the other board's marhala, and the other way round.
    await expect(list({ marhalaId: other.marhala })).rejects.toThrow(FK);
    await expect(
      list({ boardId: other.board, examYearId: a.yearId, marhalaId: other.marhala }),
    ).rejects.toThrow(FK);
    // One list per year and marhala.
    await expect(list({})).rejects.toThrow(UNIQUE);
    // A candidate naming Befaq's list under the other board's year.
    await expect(addCandidate(a, { examYearId: other.year })).rejects.toThrow(FK);
    await inTenant(a, async (tx) => {
      await tx.boardExamYear.delete({ where: { id: other.year } });
      await tx.examBoardMarhala.delete({ where: { id: other.marhala } });
      await tx.examBoard.delete({ where: { id: other.board } });
    });
  });

  it('a board, a marhala, a year and a list in use cannot be deleted (RESTRICT)', async () => {
    await addCandidate(a);
    await expect(
      inTenant(a, (tx) => tx.examBoard.delete({ where: { id: a.boardId } })),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) => tx.examBoardMarhala.delete({ where: { id: a.marhalaId } })),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) => tx.boardRegistrationList.delete({ where: { id: a.listId } })),
    ).rejects.toThrow(FK);
    await expect(
      inTenant(a, (tx) => tx.student.delete({ where: { id: a.students[0]! } })),
    ).rejects.toThrow(/Foreign key|permission denied/i);
    await clearCandidates(a);
  });

  it("the logo is one of the institute's own LOGO files, used once", async () => {
    const aLogo = await logo(a);
    const aSeal = await logo(a, 'SEAL');
    const bLogo = await logo(b);
    const setLogo = (m: Madrasa, boardId: string, fileId: string) =>
      inTenant(m, (tx) =>
        tx.examBoard.update({ where: { id: boardId }, data: { logoFileId: fileId } }),
      );
    // A seal is not a logo; B's logo is not A's.
    await expect(setLogo(a, a.boardId, aSeal)).rejects.toThrow(FK);
    await expect(setLogo(a, a.boardId, bLogo)).rejects.toThrow(FK);
    await setLogo(a, a.boardId, aLogo);
    // Used in one place.
    const second = await inTenant(a, (tx) =>
      tx.examBoard.create({ data: { tenantId: a.tenantId, nameBn: 'দ্বিতীয়' } }),
    );
    await expect(setLogo(a, second.id, aLogo)).rejects.toThrow(UNIQUE);
    // The kind is fixed.
    await expect(
      inTenant(a, (tx) => tx.$executeRaw`UPDATE exam_boards SET logo_file_kind = 'SEAL'`),
    ).rejects.toThrow(DENIED);
    // A file still in use is not deleted.
    await expect(
      inTenant(a, (tx) => tx.storedFile.delete({ where: { id: aLogo } })),
    ).rejects.toThrow(FK);
    await inTenant(a, async (tx) => {
      await tx.examBoard.update({ where: { id: a.boardId }, data: { logoFileId: null } });
      await tx.examBoard.delete({ where: { id: second.id } });
    });
  });

  it('every grant: UPDATE by column, the fixed columns refused, DELETE allowed', async () => {
    await addCandidate(a);
    for (const sql of [
      'UPDATE exam_boards SET tenant_id = tenant_id',
      'UPDATE exam_board_marhalas SET board_id = board_id',
      'UPDATE exam_board_marhalas SET tenant_id = tenant_id',
      'UPDATE board_exam_years SET board_id = board_id',
      'UPDATE board_registration_lists SET exam_year_id = exam_year_id',
      'UPDATE board_registration_lists SET marhala_id = marhala_id',
      'UPDATE board_registration_lists SET board_id = board_id',
      'UPDATE board_candidates SET student_id = student_id',
      'UPDATE board_candidates SET list_id = list_id',
      'UPDATE board_candidates SET exam_year_id = exam_year_id',
      'UPDATE board_candidates SET tenant_id = tenant_id',
      // The class at registration is written once (BR-21).
      'UPDATE board_candidates SET class_name_bn = class_name_bn',
      'UPDATE board_candidates SET class_name_en = class_name_en',
      'UPDATE board_candidates SET section_name = section_name',
      'UPDATE board_candidates SET roll = roll',
    ]) {
      await expect(
        inTenant(a, (tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(DENIED);
    }
    // What the screens change is writable.
    await inTenant(a, async (tx) => {
      await tx.$executeRaw`UPDATE exam_boards SET name_bn = name_bn, name_en = 'Befaq',
        name_ar = name_ar, short_name = 'বেফাক', address_bn = 'ঢাকা', address_en = 'Dhaka',
        address_ar = 'داكا', ilhaq_no = '77', logo_file_id = NULL, sort_order = 1,
        is_active = true, updated_at = now()`;
      await tx.$executeRaw`UPDATE exam_board_marhalas SET name_bn = name_bn, name_en = 'Takmil',
        name_ar = name_ar, class_level_id = class_level_id, sort_order = 1, is_active = true,
        updated_at = now()`;
      await tx.$executeRaw`UPDATE board_exam_years SET hijri_year = hijri_year,
        gregorian_year = gregorian_year, updated_at = now()`;
      await tx.$executeRaw`UPDATE board_registration_lists SET markaz_name_bn = 'মারকায',
        markaz_name_ar = 'المركز', markaz_code = 'M-12', registration_fee_paisa = 1,
        exam_fee_paisa = 2, finalized_at = NULL, finalized_by_id = NULL, updated_at = now()`;
      await tx.$executeRaw`UPDATE board_candidates SET serial_no = serial_no, name_bn = name_bn,
        name_en = 'Abdullah', name_ar = name_ar, father_name_bn = 'পিতা', father_name_en = 'F',
        father_name_ar = 'أب', mother_name_bn = 'মাতা', mother_name_en = 'M',
        mother_name_ar = 'أم', date_of_birth = '2008-01-02', registration_no = 'R-1',
        updated_at = now()`;
    });
    await clearCandidates(a);
  });

  it("a board's Bangla name once per institute; another institute may use it (BR-22)", async () => {
    const befaq = 'বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ';
    await expect(
      inTenant(a, (tx) => tx.examBoard.create({ data: { tenantId: a.tenantId, nameBn: befaq } })),
    ).rejects.toThrow(UNIQUE);
    // Both institutes have their own Befaq.
    const counts = await Promise.all(
      [a, b].map((m) => inTenant(m, (tx) => tx.examBoard.count({ where: { nameBn: befaq } }))),
    );
    expect(counts).toEqual([1, 1]);
  });

  it('one registration per student, board and exam year; a registration number once a year', async () => {
    await addCandidate(a, { serialNo: 1, registrationNo: 'R-100' });
    // The same student again in the year, whatever the serial.
    await expect(addCandidate(a, { serialNo: 2 })).rejects.toThrow(UNIQUE);
    // Another student with the same registration number.
    await expect(
      addCandidate(a, { studentId: a.students[1]!, serialNo: 2, registrationNo: 'R-100' }),
    ).rejects.toThrow(UNIQUE);
    // Without numbers yet: fine.
    await addCandidate(a, { studentId: a.students[1]!, serialNo: 2, registrationNo: null });
    await addCandidate(a, { studentId: a.students[2]!, serialNo: 3, registrationNo: null });
    await clearCandidates(a);
  });

  it('one candidate per serial; a renumbering in one statement passes through its own serials', async () => {
    const ids: string[] = [];
    for (const [i, s] of a.students.slice(0, 3).entries()) {
      ids.push((await addCandidate(a, { studentId: s, serialNo: i + 1 })).id);
    }
    await expect(addCandidate(a, { studentId: a.students[3]!, serialNo: 2 })).rejects.toThrow(
      UNIQUE,
    );
    // Reverse the order (3, 2, 1) in one UPDATE: checked at the statement's end.
    await inTenant(
      a,
      (tx) => tx.$executeRaw`
      UPDATE board_candidates c SET serial_no = v.serial
        FROM (VALUES (${ids[0]}::uuid, 3), (${ids[1]}::uuid, 2), (${ids[2]}::uuid, 1))
          AS v(id, serial)
       WHERE c.id = v.id`,
    );
    const rows = await inTenant(a, (tx) =>
      tx.boardCandidate.findMany({ orderBy: { serialNo: 'asc' }, select: { id: true } }),
    );
    expect(rows.map((r) => r.id)).toEqual([ids[2], ids[1], ids[0]]);
    // A statement that ends with two candidates on one serial is refused.
    await expect(
      inTenant(a, (tx) => tx.$executeRaw`UPDATE board_candidates SET serial_no = 1`),
    ).rejects.toThrow(/unique|duplicate/i);
    await clearCandidates(a);
  });

  it('two transactions taking the same serial at once: the second waits and fails', async () => {
    let firstXid = '';
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const first = inTenant(a, async (tx) => {
      await tx.boardCandidate.create({ data: candidateData(a, { serialNo: 1 }) });
      firstXid = (
        await tx.$queryRaw<{ xid: string }[]>`SELECT (txid_current() % 4294967296)::text AS xid`
      )[0]!.xid;
      await released;
    });
    await vi.waitFor(() => expect(firstXid).not.toBe(''), { timeout: 10_000 });
    const second = addCandidate(a, { studentId: a.students[1]!, serialNo: 1 });
    // Its expected failure is watched from the start: it can reject while the test still awaits the
    // first transaction, and a rejection with no handler yet is an unhandled error in Vitest.
    const secondFails = expect(second).rejects.toThrow(/unique|duplicate/i);
    // The second insert waits on the first transaction.
    await vi.waitFor(
      async () => {
        const [w] = await inTenant(
          b,
          (tx) => tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
           WHERE NOT granted AND locktype = 'transactionid' AND transactionid::text = ${firstXid}`,
        );
        expect(w!.n).toBeGreaterThan(0);
      },
      { timeout: 15_000, interval: 25 },
    );
    release();
    await first;
    await secondFails;
    const rows = await inTenant(a, (tx) => tx.boardCandidate.findMany());
    expect(rows.map((r) => [r.studentId, r.serialNo])).toEqual([[a.students[0], 1]]);
    await clearCandidates(a);
  });

  it('the CHECKs', async () => {
    const board = (data: Partial<Prisma.ExamBoardUncheckedCreateInput>) =>
      inTenant(a, (tx) =>
        tx.examBoard.create({ data: { tenantId: a.tenantId, nameBn: 'বোর্ড', ...data } }),
      );
    await expect(board({ nameBn: '  ' })).rejects.toThrow(/exam_boards_name_bn/);
    await expect(board({ nameBn: 'x'.repeat(121) })).rejects.toThrow(/exam_boards_name_bn/);
    await expect(board({ nameEn: 'Befaq‮' })).rejects.toThrow(/exam_boards_name_en/);
    await expect(board({ nameAr: 'Befaq' })).rejects.toThrow(/exam_boards_name_ar/);
    await expect(board({ nameAr: 'وفاق‏' })).rejects.toThrow(/exam_boards_name_ar/);
    await expect(board({ addressAr: 'Dhaka' })).rejects.toThrow(/exam_boards_address_ar/);
    await expect(board({ addressBn: 'ক'.repeat(301) })).rejects.toThrow(/exam_boards_address_bn/);
    await expect(board({ shortName: 'x'.repeat(31) })).rejects.toThrow(/exam_boards_short_name/);
    await expect(board({ ilhaqNo: '১২৩' })).rejects.toThrow(/exam_boards_ilhaq_no/);
    await expect(board({ ilhaqNo: 'ab-1' })).rejects.toThrow(/exam_boards_ilhaq_no/);
    await expect(board({ sortOrder: 10000 })).rejects.toThrow(/exam_boards_sort_order/);
    await expect(
      inTenant(a, (tx) =>
        tx.examBoardMarhala.create({
          data: { tenantId: a.tenantId, boardId: a.boardId, nameBn: 'ফযীলত', nameAr: '123' },
        }),
      ),
    ).rejects.toThrow(/exam_board_marhalas_name_ar/);
    const year = (hijriYear: number, gregorianYear: number) =>
      inTenant(a, (tx) =>
        tx.boardExamYear.create({
          data: { tenantId: a.tenantId, boardId: a.boardId, hijriYear, gregorianYear },
        }),
      );
    await expect(year(1399, 2027)).rejects.toThrow(/board_exam_years_hijri_year/);
    await expect(year(1449, 1999)).rejects.toThrow(/board_exam_years_gregorian_year/);
    await expect(year(1448, 2027)).rejects.toThrow(UNIQUE);
    const setList = (data: Prisma.BoardRegistrationListUncheckedUpdateInput) =>
      inTenant(a, (tx) => tx.boardRegistrationList.update({ where: { id: a.listId }, data }));
    await expect(setList({ registrationFeePaisa: -1 })).rejects.toThrow(
      /board_registration_lists_fees/,
    );
    await expect(setList({ examFeePaisa: 100_000_001 })).rejects.toThrow(
      /board_registration_lists_fees/,
    );
    await expect(setList({ markazCode: 'm 1' })).rejects.toThrow(
      /board_registration_lists_markaz_code/,
    );
    await expect(setList({ markazNameAr: 'Markaz' })).rejects.toThrow(
      /board_registration_lists_markaz_name_ar/,
    );
    // The class at registration (BR-21): all or none, the class in both scripts, a roll ≥ 1.
    const from = /board_candidates_registered_from/;
    await expect(addCandidate(a, { classNameBn: 'দাওরা', classNameEn: null })).rejects.toThrow(
      from,
    );
    await expect(addCandidate(a, { sectionName: 'ক' })).rejects.toThrow(from);
    await expect(
      addCandidate(a, { classNameBn: 'দাওরা', classNameEn: 'Dawrah', roll: 0 }),
    ).rejects.toThrow(from);
    await expect(
      addCandidate(a, { classNameBn: ' ', classNameEn: 'Dawrah', roll: 1 }),
    ).rejects.toThrow(from);
    await addCandidate(a, {
      classNameBn: 'দাওরায়ে হাদীস',
      classNameEn: 'Dawrah',
      sectionName: 'ক',
      roll: 3,
    });
    await addCandidate(a, { studentId: a.students[1]!, serialNo: 2 });
    await clearCandidates(a);
    const [user] = await inTenant(
      a,
      (tx) => tx.$queryRaw<{ id: string }[]>`
      SELECT app_find_or_create_user(${randomPhone()}, 'Muhtamim', NULL)::text AS id`,
    );
    await expect(setList({ finalizedById: user!.id })).rejects.toThrow(
      /board_registration_lists_finalized/,
    );
    await setList({ finalizedAt: new Date(), finalizedById: user!.id });
    await setList({ finalizedAt: null, finalizedById: null });

    await expect(addCandidate(a, { serialNo: 0 })).rejects.toThrow(/board_candidates_serial_no/);
    await expect(addCandidate(a, { serialNo: 10000 })).rejects.toThrow(
      /board_candidates_serial_no/,
    );
    await expect(addCandidate(a, { nameAr: 'Abdullah' })).rejects.toThrow(
      /board_candidates_name_ar/,
    );
    await expect(addCandidate(a, { fatherNameAr: 'عبد‫الله' })).rejects.toThrow(
      /board_candidates_father_name_ar/,
    );
    await expect(addCandidate(a, { motherNameBn: '' })).rejects.toThrow(
      /board_candidates_mother_name_bn/,
    );
    await expect(addCandidate(a, { fatherNameEn: 'A\u0007B' })).rejects.toThrow(
      /board_candidates_father_name_en/,
    );
    await expect(addCandidate(a, { registrationNo: 'r 1' })).rejects.toThrow(
      /board_candidates_registration_no/,
    );
    // Arabic names with harakat, Bangla with its joiners, and a plain number are fine.
    await addCandidate(a, {
      nameAr: 'مُحَمَّد',
      fatherNameBn: 'আব্দুর‍রহমান',
      registrationNo: '2027/TK-0001',
    });
    await clearCandidates(a);
  });
});
