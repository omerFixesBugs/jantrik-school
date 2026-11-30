import { Injectable, NotFoundException } from '@nestjs/common';
import { dateFromDb, type IsoDate } from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { ExamResultsService, type ReportCardsBody } from './results/exam-results.service.js';

/** An exam a student has a published result in, at its class's published version. */
export interface StudentPublishedExam {
  examId: string;
  nameBn: string;
  nameEn: string;
  startsOn: IsoDate;
  endsOn: IsoDate;
  /** The exam class's published version the result belongs to. */
  publishedVersion: number;
}

/** An exam class's publication, as the register compares an issued marksheet's snapshot with it. */
export interface ExamClassPublication {
  isPublished: boolean;
  publishedVersion: number;
}

/**
 * Published exam data for documents (sprint 1 P9b; CLAUDE.md rule 4: the documents module never
 * reads exam tables). Only classes published now count, and only results of their current
 * published version (an older version's rows are history). The transfer certificate's "last
 * exam" is offered from here; issued marksheets read their cards here too (Task 14).
 */
@Injectable()
export class ExamDocumentsReader {
  constructor(
    private readonly db: Db,
    private readonly results: ExamResultsService,
  ) {}

  /**
   * For an issue of marksheets: the exam FOR SHARE, then its class FOR SHARE (the exams module's
   * lock order, docs/exams.md: publish and unpublish take the class FOR UPDATE), held to the end
   * of the request's transaction, so the cards read after it are one published version and no
   * publish runs until the issue commits. 404 for a class not of this exam (or institute); 422
   * NOT_PUBLISHED while its results are not published.
   */
  async lockPublishedClass(examId: string, examClassId: string): Promise<ExamClassPublication> {
    const tx = this.db.tx;
    const exam = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.exams WHERE id = ${examId}::uuid FOR SHARE`;
    if (exam.length === 0) throw new NotFoundException('Exam not found');
    const [row] = await tx.$queryRaw<{ is_published: boolean; published_version: number }[]>`
      SELECT is_published, published_version FROM public.exam_classes
       WHERE id = ${examClassId}::uuid AND exam_id = ${examId}::uuid
         FOR SHARE`;
    if (!row) throw new NotFoundException('Exam class not found');
    if (!row.is_published) {
      throw apiError(422, 'NOT_PUBLISHED', 'Publish the results of this class first');
    }
    return { isPublished: true, publishedVersion: row.published_version };
  }

  /**
   * A published class's report cards (or one section's), at its current published version. Call
   * it after lockPublishedClass, in the same transaction.
   */
  publishedCards(examClassId: string, sectionId?: string): Promise<ReportCardsBody> {
    return this.results.cardsForDocuments(examClassId, sectionId);
  }

  /** Each exam class's publication now (the register's "changed since issue", P9-O). */
  async publications(examClassIds: string[]): Promise<Map<string, ExamClassPublication>> {
    if (examClassIds.length === 0) return new Map();
    const rows = await this.db.tx.examClass.findMany({
      where: { id: { in: [...new Set(examClassIds)] } },
      select: { id: true, isPublished: true, publishedVersion: true },
    });
    return new Map(
      rows.map((r) => [r.id, { isPublished: r.isPublished, publishedVersion: r.publishedVersion }]),
    );
  }

  /**
   * The exams of a year in which the student has a published result, in date order; none without
   * the EXAMS module, whatever its tables hold (review round 1 of #57).
   */
  async publishedExamsOf(
    studentId: string,
    academicYearId: string,
  ): Promise<StudentPublishedExam[]> {
    const exams = await this.db.tx.tenantModule.findFirst({
      where: { moduleKey: 'EXAMS', enabled: true },
      select: { id: true },
    });
    if (!exams) return [];
    const rows = await this.db.tx.examResult.findMany({
      where: {
        studentId,
        examClass: { isPublished: true, exam: { academicYearId } },
      },
      select: {
        publishedVersion: true,
        examClass: {
          select: {
            publishedVersion: true,
            exam: {
              select: { id: true, nameBn: true, nameEn: true, startsOn: true, endsOn: true },
            },
          },
        },
      },
    });
    return rows
      .filter((r) => r.publishedVersion === r.examClass.publishedVersion)
      .map((r) => ({
        examId: r.examClass.exam.id,
        nameBn: r.examClass.exam.nameBn,
        nameEn: r.examClass.exam.nameEn,
        startsOn: dateFromDb(r.examClass.exam.startsOn),
        endsOn: dateFromDb(r.examClass.exam.endsOn),
        publishedVersion: r.publishedVersion,
      }))
      .sort(
        (a, b) =>
          a.endsOn.localeCompare(b.endsOn) ||
          a.startsOn.localeCompare(b.startsOn) ||
          a.examId.localeCompare(b.examId),
      );
  }
}
