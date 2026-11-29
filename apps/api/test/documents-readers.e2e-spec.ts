import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import { dateToDb, type FeeHeadView, type FeeLedger } from '@jantrik/shared';
import { ExamDocumentsReader } from '../src/exams/exam-documents-reader.js';
import { FeeBalanceReader } from '../src/fees/fee-balance-reader.js';
import { TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
import { feesSchool, type FeesSchool } from './support/fees.js';
import {
  bearer,
  createHarness,
  createTenant,
  http,
  testYear,
  type Harness,
} from './support/harness.js';

// Sprint 1 P9b, Task 10 (docs/plans/sprint-1-p9-documents-register.md): the fee balance and the
// published exams reach the documents module only through their own modules' readers. The TC's
// dues check is the ledger's own answer, after generating the student's dues; it writes nothing
// else.

describe('the readers documents use', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(() => h.close());

  const asJob = <T>(tenantId: string, fn: () => Promise<T>) =>
    h.app.get(TenantJobRunner).run(tenantId, fn);

  describe('FeeBalanceReader.owedToday', () => {
    let s: FeesSchool;

    beforeAll(async () => {
      s = await feesSchool(h);
      const admin = (path: string, body: object, method: 'post' | 'put' = 'post') =>
        http(h)[method](path).set(bearer(s.tokens.admin)).send(body);
      const tuition = (
        await admin('/fees/heads', {
          nameBn: 'মাসিক বেতন',
          nameEn: 'Monthly tuition',
          kind: 'TUITION',
          frequency: 'MONTHLY',
          dueDay: 10,
          fine: { type: 'NONE', amountPaisa: 0, capPaisa: null },
        }).expect(201)
      ).body as FeeHeadView;
      await admin(
        '/fees/amounts',
        {
          academicYearId: s.yearId,
          amounts: [
            { feeHeadId: tuition.id, classLevelId: s.class6, amountPaisa: 100000 },
            { feeHeadId: tuition.id, classLevelId: s.class9, amountPaisa: 150000 },
          ],
        },
        'put',
      ).expect(200);
      await admin(
        '/fees/settings',
        {
          duesFrom: `${s.months.previous}-01`,
          receiptSmsEnabled: false,
          sibling: null,
          receiptNote: null,
        },
        'put',
      ).expect(200);
    });

    const counts = (tenantId: string, studentId: string) =>
      withTenant(h.prisma, tenantId, async (tx) => ({
        dues: await tx.feeDue.count({ where: { studentId } }),
        payments: await tx.feePayment.count({ where: { studentId } }),
      }));

    it('a student nobody opened yet: generates their dues and counts them, the ledger’s answer', async () => {
      const student = s.students[0]!.id;
      expect(await counts(s.tenantId, student)).toEqual({ dues: 0, payments: 0 });
      const balance = await asJob(s.tenantId, () => h.app.get(FeeBalanceReader).owedToday(student));
      // Last month and this month at 1 000 taka each.
      expect(balance).toEqual({ paisa: 200000, asOf: s.today });
      const after = await counts(s.tenantId, student);
      expect(after).toEqual({ dues: 2, payments: 0 });
      const ledger = (
        await http(h)
          .get(`/fees/students/${student}/ledger`)
          .set(bearer(s.tokens.accountant))
          .expect(200)
      ).body as FeeLedger;
      expect(ledger.totals.balance).toBe(balance!.paisa);
      // The ledger generated nothing more: the reader had made exactly its dues.
      expect(await counts(s.tenantId, student)).toEqual(after);
    });

    it('a paid-up student owes 0; asking again writes nothing', async () => {
      const student = s.students[3]!.id;
      const ledger = (
        await http(h)
          .get(`/fees/students/${student}/ledger`)
          .set(bearer(s.tokens.accountant))
          .expect(200)
      ).body as FeeLedger;
      const open = ledger.dues.filter((d) => d.status === 'OPEN' && d.balance.total > 0);
      const outstanding = open.reduce((n, d) => n + d.balance.total, 0);
      await http(h)
        .post('/fees/payments')
        .set(bearer(s.tokens.accountant))
        .send({
          studentId: student,
          dueIds: open.map((d) => d.id),
          amountPaisa: outstanding,
          expectedOutstandingPaisa: outstanding,
          clientRequestId: randomUUID(),
        })
        .expect(201);
      const before = await counts(s.tenantId, student);
      const balance = await asJob(s.tenantId, () => h.app.get(FeeBalanceReader).owedToday(student));
      expect(balance).toEqual({ paisa: 0, asOf: s.today });
      expect(await counts(s.tenantId, student)).toEqual(before);
    });

    it('without the FEES module: null, and nothing is generated', async () => {
      const t = await createTenant(h);
      const student = await withTenant(h.prisma, t.id, (tx) =>
        tx.student.create({
          data: { tenantId: t.id, studentCode: `N-${randomUUID().slice(0, 8)}`, nameEn: 'No fees' },
          select: { id: true },
        }),
      );
      await expect(
        asJob(t.id, () => h.app.get(FeeBalanceReader).owedToday(student.id)),
      ).resolves.toBeNull();
      expect(await counts(t.id, student.id)).toEqual({ dues: 0, payments: 0 });
    });
  });

  describe('ExamDocumentsReader.publishedExamsOf', () => {
    it('only classes published now, only results of their current version, in date order', async () => {
      const t = await createTenant(h, { modules: ['EXAMS'] });
      const year = testYear(h);
      const fixture = await withTenant(h.prisma, t.id, async (tx) => {
        const current = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
        const other = await tx.academicYear.create({
          data: {
            tenantId: t.id,
            name: String(year - 1),
            startDate: dateToDb(`${year - 1}-01-01`),
            endDate: dateToDb(`${year - 1}-12-31`),
            isCurrent: false,
          },
        });
        const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
        const section = await tx.section.create({
          data: {
            tenantId: t.id,
            academicYearId: current.id,
            classLevelId: classLevel.id,
            name: 'ক',
          },
        });
        const student = await tx.student.create({
          data: { tenantId: t.id, studentCode: `E-${randomUUID().slice(0, 8)}`, nameEn: 'Exam' },
          select: { id: true },
        });
        const exam = async (
          name: string,
          academicYearId: string,
          endsOn: string,
          cls: { published: boolean; version: number },
          resultVersion: number | null,
        ) => {
          const e = await tx.exam.create({
            data: {
              tenantId: t.id,
              academicYearId,
              kind: 'OTHER',
              nameBn: `${name} বাংলা`,
              nameEn: name,
              startsOn: dateToDb(endsOn),
              endsOn: dateToDb(endsOn),
              resultMode: 'GPA',
              meritOrder: ['GPA', 'TOTAL_MARKS', 'ROLL'],
              failedRanking: 'AFTER_PASSED',
              status: 'OPEN',
            },
          });
          const ec = await tx.examClass.create({
            data: {
              tenantId: t.id,
              examId: e.id,
              classLevelId: classLevel.id,
              isPublished: cls.published,
              publishedVersion: cls.version,
              publishedAt: new Date(),
            },
          });
          await tx.examCandidate.create({
            data: {
              tenantId: t.id,
              examId: e.id,
              studentId: student.id,
              classLevelId: classLevel.id,
              sectionId: section.id,
            },
          });
          if (resultVersion !== null) {
            await tx.examResult.create({
              data: {
                tenantId: t.id,
                examId: e.id,
                examClassId: ec.id,
                classLevelId: classLevel.id,
                studentId: student.id,
                sectionId: section.id,
                totalH: 50000,
                fullMarks: 600,
                percentH: 8333,
                gpaH: 500,
                passed: true,
                failedSubjects: 0,
                subjects: [],
                publishedVersion: resultVersion,
              },
            });
          }
          return e.id;
        };
        return {
          student: student.id,
          currentYear: current.id,
          annual: await exam(
            'Annual',
            current.id,
            `${year}-11-20`,
            { published: true, version: 2 },
            2,
          ),
          halfYearly: await exam(
            'Half-yearly',
            current.id,
            `${year}-06-15`,
            { published: true, version: 1 },
            1,
          ),
          // Unpublished now (its rows stay), a result of an older version, another year, none.
          unpublished: await exam(
            'Test',
            current.id,
            `${year}-09-01`,
            { published: false, version: 1 },
            1,
          ),
          stale: await exam(
            'Model',
            current.id,
            `${year}-10-01`,
            { published: true, version: 3 },
            2,
          ),
          lastYear: await exam(
            'Old',
            other.id,
            `${year - 1}-11-20`,
            { published: true, version: 1 },
            1,
          ),
          noResult: await exam(
            'Absent',
            current.id,
            `${year}-08-01`,
            { published: true, version: 1 },
            null,
          ),
        };
      });
      const exams = await asJob(t.id, () =>
        h.app.get(ExamDocumentsReader).publishedExamsOf(fixture.student, fixture.currentYear),
      );
      expect(exams).toEqual([
        {
          examId: fixture.halfYearly,
          nameBn: 'Half-yearly বাংলা',
          nameEn: 'Half-yearly',
          startsOn: `${year}-06-15`,
          endsOn: `${year}-06-15`,
          publishedVersion: 1,
        },
        {
          examId: fixture.annual,
          nameBn: 'Annual বাংলা',
          nameEn: 'Annual',
          startsOn: `${year}-11-20`,
          endsOn: `${year}-11-20`,
          publishedVersion: 2,
        },
      ]);
      // Another institute's context sees none of them.
      const other = await createTenant(h, { modules: ['EXAMS'] });
      await expect(
        asJob(other.id, () =>
          h.app.get(ExamDocumentsReader).publishedExamsOf(fixture.student, fixture.currentYear),
        ),
      ).resolves.toEqual([]);
    });

    it('without the EXAMS module: none, whatever the tables hold (review round 1 of #57, nit)', async () => {
      const t = await createTenant(h);
      const year = testYear(h);
      const f = await withTenant(h.prisma, t.id, async (tx) => {
        const current = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
        const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
        const section = await tx.section.create({
          data: {
            tenantId: t.id,
            academicYearId: current.id,
            classLevelId: classLevel.id,
            name: 'ক',
          },
        });
        const student = await tx.student.create({
          data: {
            tenantId: t.id,
            studentCode: `X-${randomUUID().slice(0, 8)}`,
            nameEn: 'No exams',
          },
          select: { id: true },
        });
        const exam = await tx.exam.create({
          data: {
            tenantId: t.id,
            academicYearId: current.id,
            kind: 'OTHER',
            nameBn: 'বার্ষিক',
            nameEn: 'Annual',
            startsOn: dateToDb(`${year}-11-20`),
            endsOn: dateToDb(`${year}-11-20`),
            resultMode: 'GPA',
            meritOrder: ['GPA', 'TOTAL_MARKS', 'ROLL'],
            failedRanking: 'AFTER_PASSED',
            status: 'OPEN',
          },
        });
        const ec = await tx.examClass.create({
          data: {
            tenantId: t.id,
            examId: exam.id,
            classLevelId: classLevel.id,
            isPublished: true,
            publishedVersion: 1,
            publishedAt: new Date(),
          },
        });
        await tx.examCandidate.create({
          data: {
            tenantId: t.id,
            examId: exam.id,
            studentId: student.id,
            classLevelId: classLevel.id,
            sectionId: section.id,
          },
        });
        await tx.examResult.create({
          data: {
            tenantId: t.id,
            examId: exam.id,
            examClassId: ec.id,
            classLevelId: classLevel.id,
            studentId: student.id,
            sectionId: section.id,
            totalH: 50000,
            fullMarks: 600,
            percentH: 8333,
            gpaH: 500,
            passed: true,
            failedSubjects: 0,
            subjects: [],
            publishedVersion: 1,
          },
        });
        return { student: student.id, year: current.id };
      });
      await expect(
        asJob(t.id, () => h.app.get(ExamDocumentsReader).publishedExamsOf(f.student, f.year)),
      ).resolves.toEqual([]);
    });
  });
});
