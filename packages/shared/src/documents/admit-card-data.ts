// Admit cards through the document designer (sprint 1 P9b, Task 13; P9-V): one entry of
// GET /exams/:id/admit-cards becomes the values its template prints. Admit cards are printed, never
// registered (P9-F): no serial, no verification code, no QR.

import type { AdmitCards } from '../exams-api.js';
import { formatDate, formatWallClock, type UiLocale } from '../format.js';
import type { DocumentCommon } from './api.js';
import type { DocumentData } from './data.js';

export type AdmitCard = AdmitCards['cards'][number];

/**
 * One admit card's values: the institute, labels, today and images from the print, the student
 * and the class they sit the exam in (the roster's, never today's enrolment: an exam of last year
 * prints last year's class), the exam, the seat and the student's own routine. No guardian and no
 * personal details.
 */
export function admitCardData(
  admit: { exam: AdmitCards['exam']; common: DocumentCommon },
  card: AdmitCard,
): DocumentData {
  const { exam, common } = admit;
  return {
    institute: common.institute,
    labels: common.labels,
    document: { ...common.document, serial: null, verifyCode: null, duplicateMark: null },
    images: { ...common.images, photo: card.photo },
    student: {
      id: card.student.id,
      code: card.student.studentCode,
      nameBn: card.student.nameBn,
      nameEn: card.student.nameEn,
      fatherNameBn: null,
      fatherNameEn: null,
      motherNameBn: null,
      motherNameEn: null,
      dateOfBirth: null,
      bloodGroup: null,
      gender: null,
      religion: null,
      birthRegistrationNo: null,
      presentAddress: null,
      permanentAddress: null,
    },
    enrolment: {
      year: exam.academicYear,
      classBn: card.classLevel.nameBn,
      classEn: card.classLevel.nameEn,
      section: card.section.name,
      groupBn: card.studyGroup?.nameBn ?? null,
      groupEn: card.studyGroup?.nameEn ?? null,
      shiftBn: null,
      shiftEn: null,
      roll: card.roll,
    },
    guardian: null,
    exam: {
      nameBn: exam.nameBn,
      nameEn: exam.nameEn,
      startsOn: exam.startsOn,
      endsOn: exam.endsOn,
    },
    seat: card.seat ? { room: card.seat.roomName, number: card.seat.seatNo } : null,
    routine: card.routine.map((r) => ({
      subjectBn: r.subject.nameBn,
      subjectEn: r.subject.nameEn,
      date: r.examDate,
      time: r.startTime,
    })),
  };
}

/** The routine block's headings in the template's language. */
export const ROUTINE_HEADINGS: Record<UiLocale, { date: string; time: string; subject: string }> = {
  bn: { date: 'তারিখ', time: 'সময়', subject: 'বিষয়' },
  en: { date: 'Date', time: 'Time', subject: 'Subject' },
};

/**
 * The routine block's rows as they print: the date and time in the template's language and
 * digits (a dash when not set), the subject's name in it (else the other language's).
 */
export function admitRoutineRows(
  data: DocumentData,
  locale: UiLocale,
): { date: string; time: string; subject: string }[] {
  return (data.routine ?? []).map((r) => ({
    date: r.date ? formatDate(r.date, locale) : '—',
    time: r.time ? formatWallClock(r.time, locale) : '—',
    subject: (locale === 'bn' ? r.subjectBn || r.subjectEn : r.subjectEn || r.subjectBn) ?? '',
  }));
}
