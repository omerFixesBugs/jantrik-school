import { randomUUID } from 'node:crypto';
import type { ExamDetail, MarkSheetView } from '@jantrik/shared';
import type { ExamsSchool } from './exams.js';
import { bearer, http, testToday, type Harness } from './harness.js';

/** What to type for one cell: (subject code, component key, student id, roll) → '56' / 'a'. */
export type MarkFn = (code: string, key: string, studentId: string, roll: number | null) => string;

/** As an admin, fill and submit every sheet of an exam's classes, then lock them all. */
export async function fillAndLock(
  h: Harness,
  token: string,
  exam: ExamDetail,
  sectionsByClass: Record<string, string[]>,
  value: MarkFn,
): Promise<void> {
  for (const ec of exam.classes) {
    for (const sectionId of sectionsByClass[ec.classLevel.id] ?? []) {
      for (const es of ec.subjects) {
        const view = (
          await http(h)
            .get('/exams/sheets')
            .query({ examSubjectId: es.id, sectionId })
            .set(bearer(token))
            .expect(200)
        ).body as MarkSheetView;
        if (view.students.length === 0) continue;
        await http(h)
          .put('/exams/sheets')
          .set(bearer(token))
          .send({
            examSubjectId: es.id,
            sectionId,
            submissionId: randomUUID(),
            baseVersion: view.sheet.version,
            action: 'SUBMIT',
            entries: view.students.flatMap((st) =>
              view.examSubject.components.map((c) => ({
                studentId: st.studentId,
                key: c.key,
                value: value(es.subject.code, c.key, st.studentId, st.roll),
              })),
            ),
          })
          .expect(200);
      }
    }
    await http(h)
      .post(`/exams/${exam.id}/classes/${ec.id}/lock-all`)
      .set(bearer(token))
      .expect(200);
  }
}

/**
 * A half-yearly exam of `school`'s class 6, its two sections' marks entered (70 % each) and locked,
 * then published (version 1). For tests that need a published class and nothing more.
 */
export async function publishedClass6(
  h: Harness,
  school: ExamsSchool,
): Promise<{ exam: ExamDetail; examClassId: string }> {
  const as = (method: 'post' | 'put', path: string, body: object = {}) =>
    http(h)[method](path).set(bearer(school.tokens.admin)).send(body);
  const today = testToday(h);
  const made = (
    await as('post', '/exams', {
      academicYearId: school.yearId,
      kind: 'HALF_YEARLY',
      nameBn: 'অর্ধবার্ষিক',
      nameEn: 'Half-yearly',
      startsOn: today,
      endsOn: today,
      resultMode: 'GPA',
    }).expect(201)
  ).body as ExamDetail;
  await as('put', `/exams/${made.id}/classes`, { classLevelIds: [school.class6] }).expect(200);
  const exam = (await as('post', `/exams/${made.id}/open`).expect(200)).body as ExamDetail;
  const examClassId = exam.classes[0]!.id;
  await fillAndLock(
    h,
    school.tokens.admin,
    exam,
    { [school.class6]: [school.sections.six, school.sections.sixB] },
    (_code, key) => String(Math.round((key === 'CQ' ? 70 : key === 'MCQ' ? 30 : 100) * 0.7)),
  );
  await as('post', `/exams/${exam.id}/classes/${examClassId}/publish`, { baseVersion: 0 }).expect(
    200,
  );
  return { exam, examClassId };
}
