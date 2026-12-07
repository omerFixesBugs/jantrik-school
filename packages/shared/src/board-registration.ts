import type { IsoDate } from './dates.js';
import { toAsciiDigits, toBanglaDigits } from './digits.js';
import { formatYear, type UiLocale } from './format.js';
import { gregorianOfHijri, HIJRI_ERA } from './hijri.js';
import { hijriAcademicYearOf } from './hijri-year.js';
import { isGeneratedGuardianName } from './people.js';
import type { GuardianRelation } from './students-values.js';

/**
 * Board registration (build program item 7, docs/plans/board-registration.md; decisions BR-1 to
 * BR-25): an institute's exam boards (Befaq and other Qawmi boards), their marhalas and exam
 * years, the markaz and the board's fees per year and marhala (information only: never a
 * student's due, never in the books), the registered candidates with a gap-free serial, and the
 * printed forms and list. Every form layout is a default (verify against a real Befaq form).
 */

/** Bangla and English names (the board's, a marhala's, the markaz's, a candidate's): 1–120. */
export const BOARD_NAME_MAX = 120;
/** A board's address in each script: 1–300. */
export const BOARD_ADDRESS_MAX = 300;
export const BOARD_SHORT_NAME_MAX = 30;
/** Serials run 1..N in a list (BR-7); N at most this. */
export const BOARD_SERIAL_MAX = 9999;
export const BOARD_HIJRI_YEAR_MIN = 1400;
export const BOARD_HIJRI_YEAR_MAX = 1600;
export const BOARD_GREGORIAN_YEAR_MIN = 2000;
export const BOARD_GREGORIAN_YEAR_MAX = 2100;
/** Students registered in one request (a class at a time). */
export const BOARD_REGISTER_MAX = 500;
/**
 * The Ilhaq number, the markaz code and the board's registration number (BR-9): ASCII capitals,
 * digits, - and /, 1–30. The database CHECK is the same pattern.
 */
export const BOARD_IDENTIFIER = /^[A-Z0-9/-]{1,30}$/;
/**
 * What board-form text never holds, the database CHECK's set: controls (C0, DEL, C1), the Arabic
 * letter mark, the left-to-right and right-to-left marks, the bidi embeddings, overrides and
 * isolates, the line and paragraph separators and the byte order mark. The joiners Bangla needs
 * (ZWJ, ZWNJ) are kept.
 */
export const BOARD_TEXT_HIDDEN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]/;
const BOARD_TEXT_HIDDEN_ALL = new RegExp(BOARD_TEXT_HIDDEN.source, 'g');
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * An identifier as typed (Bangla digits, lower case, spaces around) → its stored form, or null
 * when it is not one.
 */
export function normalizeBoardIdentifier(input: string): string | null {
  const value = toAsciiDigits(input.trim()).toUpperCase();
  return BOARD_IDENTIFIER.test(value) ? value : null;
}

/**
 * A copied name made fit for the form: the hidden characters dropped, trimmed; null when nothing
 * is left or it is longer than the form takes (the office types it then).
 */
export function cleanBoardText(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  const clean = value.replace(BOARD_TEXT_HIDDEN_ALL, '').replace(LONE_SURROGATE, '').trim();
  return clean.length >= 1 && clean.length <= max ? clean : null;
}

// ─────────────────────────── Fees (BR-5) ───────────────────────────

/** The board's fees per candidate, in paisa: information only, never a due. */
export interface BoardFees {
  registrationFeePaisa: number;
  examFeePaisa: number;
}

export interface BoardFeeTotals {
  perCandidatePaisa: number;
  registrationPaisa: number;
  examPaisa: number;
  totalPaisa: number;
}

/** A list's fees: per candidate (registration + exam) and for its candidates. */
export function boardFeeTotals(fees: BoardFees, candidateCount: number): BoardFeeTotals {
  const perCandidatePaisa = fees.registrationFeePaisa + fees.examFeePaisa;
  return {
    perCandidatePaisa,
    registrationPaisa: fees.registrationFeePaisa * candidateCount,
    examPaisa: fees.examFeePaisa * candidateCount,
    totalPaisa: perCandidatePaisa * candidateCount,
  };
}

export interface BoardCountTotal {
  candidateCount: number;
  totalPaisa: number;
}

/** An exam year's candidates and fee total over its lists. */
export function boardYearTotal(lists: readonly BoardCountTotal[]): BoardCountTotal {
  return lists.reduce(
    (sum, l) => ({
      candidateCount: sum.candidateCount + l.candidateCount,
      totalPaisa: sum.totalPaisa + l.totalPaisa,
    }),
    { candidateCount: 0, totalPaisa: 0 },
  );
}

// ─────────────────────────── The form's copy (BR-8) ───────────────────────────

/** The form's fields of a candidate, in the order the form asks for them. */
export const CANDIDATE_FORM_FIELDS = [
  'nameBn',
  'nameEn',
  'nameAr',
  'fatherNameBn',
  'fatherNameEn',
  'fatherNameAr',
  'motherNameBn',
  'motherNameEn',
  'motherNameAr',
  'dateOfBirth',
] as const;
export type CandidateFormField = (typeof CANDIDATE_FORM_FIELDS)[number];
export type CandidateForm = Record<CandidateFormField, string | null>;

/** What registration copies from: the student record and the student's guardians. */
export interface CandidateSource {
  nameBn: string | null;
  nameEn: string | null;
  fatherNameBn: string | null;
  fatherNameEn: string | null;
  motherNameBn: string | null;
  motherNameEn: string | null;
  dateOfBirth: IsoDate | null;
  guardians: readonly {
    relation: GuardianRelation;
    nameBn: string | null;
    nameEn: string | null;
  }[];
}

/** An earlier candidacy's Arabic names (any board), latest first. */
export interface EarlierCandidacy {
  nameAr: string | null;
  fatherNameAr: string | null;
  motherNameAr: string | null;
}

/**
 * The form's copy at registration (BR-8): the names and the parents' names in Bangla and English
 * and the birth date from the student (a parent's name the student record lacks from that
 * parent's guardian record, never a generated "Guardian of" name); each Arabic name from the
 * latest earlier candidacy that has it, else null. A Bangla or English name never fills an
 * Arabic field.
 */
export function candidateDefaults(
  student: CandidateSource,
  earlier: readonly EarlierCandidacy[],
): CandidateForm {
  const parent = (relation: GuardianRelation) =>
    student.guardians.find((g) => g.relation === relation && !isGeneratedGuardianName(g));
  const father = parent('FATHER');
  const mother = parent('MOTHER');
  // The first value the form can hold: one too long or blank falls back to the next.
  const text = (...values: (string | null | undefined)[]) => {
    for (const v of values) {
      const clean = cleanBoardText(v, BOARD_NAME_MAX);
      if (clean) return clean;
    }
    return null;
  };
  const arabic = (key: keyof EarlierCandidacy) => earlier.find((e) => e[key])?.[key] ?? null;
  return {
    nameBn: text(student.nameBn),
    nameEn: text(student.nameEn),
    nameAr: arabic('nameAr'),
    fatherNameBn: text(student.fatherNameBn, father?.nameBn),
    fatherNameEn: text(student.fatherNameEn, father?.nameEn),
    fatherNameAr: arabic('fatherNameAr'),
    motherNameBn: text(student.motherNameBn, mother?.nameBn),
    motherNameEn: text(student.motherNameEn, mother?.nameEn),
    motherNameAr: arabic('motherNameAr'),
    dateOfBirth: student.dateOfBirth,
  };
}

/** The fields a candidate's form still lacks, in the form's order (the list's warnings). */
export function candidateGaps(form: CandidateForm): CandidateFormField[] {
  return CANDIDATE_FORM_FIELDS.filter((f) => !form[f]);
}

/** A candidate's (or a board's) name in the UI's language, else the other one. */
export function candidateName(
  names: { nameBn: string | null; nameEn: string | null },
  locale: UiLocale,
): string {
  return (locale === 'bn' ? names.nameBn || names.nameEn : names.nameEn || names.nameBn) ?? '';
}

// ─────────────────────────── Serials and printing (BR-7, BR-12) ───────────────────────────

/** Serials 1..N in the given order. */
export function renumber(order: readonly string[]): { id: string; serialNo: number }[] {
  return order.map((id, i) => ({ id, serialNo: i + 1 }));
}

/** The order with one candidate moved up (-1) or down (+1); unchanged at the ends. */
export function moveCandidate(order: readonly string[], id: string, delta: -1 | 1): string[] {
  const next = [...order];
  const i = next.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

export const BOARD_PRINT_KINDS = ['FORMS', 'LIST'] as const;
export type BoardPrintKind = (typeof BOARD_PRINT_KINDS)[number];

/** Which candidates to print (BR-12); the ticked ones by their serials (BR-20). */
export type BoardPrintChoice =
  | { kind: 'ALL' }
  | { kind: 'SELECTED'; serials: readonly number[] }
  | { kind: 'RANGE'; from: number; to: number };

/** The candidates to print, always in serial order; a range is inclusive either way round. */
export function printSelection<T extends { id: string; serialNo: number }>(
  candidates: readonly T[],
  choice: BoardPrintChoice,
): T[] {
  const sorted = [...candidates].sort((a, b) => a.serialNo - b.serialNo);
  if (choice.kind === 'ALL') return sorted;
  if (choice.kind === 'SELECTED') {
    const serials = new Set(choice.serials);
    return sorted.filter((c) => serials.has(c.serialNo));
  }
  const from = Math.min(choice.from, choice.to);
  const to = Math.max(choice.from, choice.to);
  return sorted.filter((c) => c.serialNo >= from && c.serialNo <= to);
}

const SERIAL_SET_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** The longest set: six serials a character up to BOARD_SERIAL_MAX. */
const SERIAL_SET_MAX_LENGTH = Math.ceil(BOARD_SERIAL_MAX / 6);

/**
 * The ticked serials for the print link (BR-20): a bit per serial, six to a URL-safe character
 * (serial 1 is the first character's lowest bit), trailing empty characters dropped. At most
 * 1,667 characters for any selection of a full list, so the link never outgrows a request header.
 */
export function encodeSerialSet(serials: readonly number[]): string {
  const chars: number[] = [];
  for (const n of serials) {
    if (!Number.isInteger(n) || n < 1 || n > BOARD_SERIAL_MAX) continue;
    const i = Math.floor((n - 1) / 6);
    while (chars.length <= i) chars.push(0);
    chars[i] = (chars[i] ?? 0) | (1 << ((n - 1) % 6));
  }
  return chars.map((c) => SERIAL_SET_ALPHABET[c]).join('');
}

/** The serials of a print link's selection, sorted; null when it is malformed or empty. */
export function decodeSerialSet(text: string): number[] | null {
  if (text.length === 0 || text.length > SERIAL_SET_MAX_LENGTH) return null;
  const serials: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const bits = SERIAL_SET_ALPHABET.indexOf(text[i]!);
    if (bits < 0) return null;
    for (let b = 0; b < 6; b++) {
      if (bits & (1 << b)) serials.push(i * 6 + b + 1);
    }
  }
  if (serials.length === 0 || serials.at(-1)! > BOARD_SERIAL_MAX) return null;
  return serials;
}

/** A serial on screen and on paper: Bangla digits in bn, never a thousands separator. */
export function formatBoardSerial(serial: number, locale: UiLocale): string {
  const text = String(serial);
  return locale === 'bn' ? toBanglaDigits(text) : text;
}

// ─────────────────────────── The exam year (BR-4) ───────────────────────────

const SHABAN = 8;

export interface BoardExamYearValue {
  hijriYear: number;
  gregorianYear: number;
}

/**
 * The exam year proposed for a new board year: the Hijri year that ends the academic year in
 * progress (the board's exams are in Shaban, before Ramadan), and the Gregorian year of its 1
 * Shaban. In Ramadan, the next one. Null outside the calendar table.
 */
export function proposeBoardExamYear(
  today: IsoDate,
  adjustDays: number,
): BoardExamYearValue | null {
  const current = hijriAcademicYearOf(today, adjustDays);
  if (current === null) return null;
  const hijriYear = current + 1;
  const shaban = gregorianOfHijri({ day: 1, month: SHABAN, year: hijriYear }, adjustDays);
  return shaban ? { hijriYear, gregorianYear: Number(shaban.slice(0, 4)) } : null;
}

/** "১৪৪৮ হিজরি (২০২৭ ঈসায়ী)" / "1448 AH (2027)". */
export function formatBoardExamYear(
  hijriYear: number,
  gregorianYear: number,
  locale: UiLocale,
): string {
  const h = formatYear(hijriYear, locale);
  const g = formatYear(gregorianYear, locale);
  return locale === 'bn' ? `${h} ${HIJRI_ERA.bn} (${g} ঈসায়ী)` : `${h} ${HIJRI_ERA.en} (${g})`;
}

// ─────────────────────────── API responses ───────────────────────────

export interface BoardNames {
  nameBn: string;
  nameEn: string | null;
  nameAr: string | null;
}

/** A board's marhala (GET /exam-boards). */
export interface ExamBoardMarhalaView extends BoardNames {
  id: string;
  /** The class whose students usually sit it; null: none. */
  classLevelId: string | null;
  sortOrder: number;
  isActive: boolean;
  /** Its lists over every year: more than 0 means it cannot be deleted, only deactivated. */
  listCount: number;
}

export interface BoardExamYearView extends BoardExamYearValue {
  id: string;
  candidateCount: number;
}

/** The board as the forms print it. */
export interface ExamBoardRef extends BoardNames {
  id: string;
  shortName: string | null;
  addressBn: string | null;
  addressEn: string | null;
  addressAr: string | null;
  ilhaqNo: string | null;
  /** The logo's file id (its version for the image cache); null: no logo. */
  logoFileId: string | null;
}

export interface ExamBoardView extends ExamBoardRef {
  sortOrder: number;
  isActive: boolean;
  marhalas: ExamBoardMarhalaView[];
  /** Newest first. */
  years: BoardExamYearView[];
}

/** GET /exam-boards. */
export interface ExamBoardsResponse {
  boards: ExamBoardView[];
  /** The year the "new exam year" dialog fills in (BR-4); null outside the calendar table. */
  proposedYear: BoardExamYearValue | null;
}

export interface BoardMarhalaRef extends BoardNames {
  id: string;
  classLevelId: string | null;
  isActive: boolean;
}

/** A list's markaz, fees and state; `id` null before its first save or registration. */
export interface BoardListState extends BoardFees {
  id: string | null;
  markazNameBn: string | null;
  markazNameAr: string | null;
  markazCode: string | null;
  /** Null: a draft (serials can change). */
  finalizedAt: string | null;
  finalizedBy: { name: string; nameBn: string | null } | null;
}

export interface BoardYearList extends BoardListState {
  marhala: BoardMarhalaRef;
  candidateCount: number;
  totals: BoardFeeTotals;
}

/** GET /exam-boards/years/:id. */
export interface BoardYearResponse {
  board: ExamBoardRef;
  year: BoardExamYearValue & { id: string };
  /** Every active marhala, and an inactive one with a list, in the board's order. */
  lists: BoardYearList[];
  total: BoardCountTotal;
}

/** Where a candidate (or a student to register) is this academic year. */
export interface BoardPlacement {
  classLevelId: string;
  classNameBn: string;
  classNameEn: string;
  classSortOrder: number;
  sectionId: string | null;
  sectionName: string | null;
  /** ASCII; null: no roll. */
  rollNo: string | null;
}

/** Where the candidate was when registered (BR-21): kept on the candidate, printed on the form. */
export interface BoardRegisteredFrom {
  classNameBn: string;
  classNameEn: string;
  sectionName: string | null;
  /** ASCII; null: no roll. */
  rollNo: string | null;
}

export interface BoardCandidateView extends CandidateForm {
  id: string;
  studentId: string;
  studentCode: string;
  serialNo: number;
  registrationNo: string | null;
  /** The class, section and roll at registration (BR-21); null for none. */
  registeredFrom: BoardRegisteredFrom | null;
  /** This academic year's class; null when not enrolled now (left after registering). */
  placement: BoardPlacement | null;
}

/** What the printed pages' header carries about the institute (as documents print it). */
export interface BoardInstituteHeader {
  /** The registered name, when the profile has no name in the UI's language. */
  name: string;
  nameBn: string | null;
  nameEn: string | null;
  addressBn: string | null;
  addressEn: string | null;
  phone: string | null;
  headTitleBn: string | null;
  headTitleEn: string | null;
  headNameBn: string | null;
  headNameEn: string | null;
  logoFileId: string | null;
}

/** GET /exam-boards/years/:id/marhalas/:marhalaId. */
export interface BoardListResponse {
  board: ExamBoardRef;
  year: BoardExamYearValue & { id: string };
  marhala: BoardMarhalaRef;
  list: BoardListState;
  /** By serial. */
  candidates: BoardCandidateView[];
  totals: BoardFeeTotals;
  institute: BoardInstituteHeader;
}

/** GET …/students: a class's active students this academic year. */
export interface BoardRegisterStudent {
  id: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  placement: BoardPlacement;
  /** Already registered with this board this exam year: in which marhala, at which serial. */
  registered: { marhala: BoardNames & { id: string }; serialNo: number } | null;
}

export interface BoardRegisterStudentsResponse {
  students: BoardRegisterStudent[];
}
