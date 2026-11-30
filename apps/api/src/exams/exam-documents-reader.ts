import { Injectable } from '@nestjs/common';
import { dateFromDb, type IsoDate } from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';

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

/**
 * Published exam data for documents (sprint 1 P9b; CLAUDE.md rule 4: the documents module never
 * reads exam tables). Only classes published now count, and only results of their current
 * published version (an older version's rows are history). The transfer certificate's "last
 * exam" is offered from here; issued marksheets (Task 14, later) read their cards here too.
 */
@Injectable()
export class ExamDocumentsReader {
  constructor(private readonly db: Db) {}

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
