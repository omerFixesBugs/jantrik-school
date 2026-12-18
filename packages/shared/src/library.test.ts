import { describe, expect, it } from 'vitest';
import {
  accessionNumber,
  copyStateProblem,
  daysOverdue,
  defaultDueOn,
  issueDatesProblem,
  labelTitle,
  normalizeAccessionNo,
  normalizeIsbn,
  renewedDueOn,
  stateChangeNeedsAdmin,
} from './library.js';
import {
  addLibraryCopiesSchema,
  createLibraryTitleSchema,
  issueLibraryLoanSchema,
  librarySettingsSchema,
  libraryMembersQuerySchema,
} from './library-schema.js';

// The library's rules (phase 2 item 4, docs/plans/phase2.md → P2-4).

describe('accession numbers (P2-4.4)', () => {
  it('scanned or typed: Bangla digits, lower case and spaces around are normalised', () => {
    expect(normalizeAccessionNo('L-000123')).toBe('L-000123');
    expect(normalizeAccessionNo(' l-০০০১২৩ ')).toBe('L-000123');
    expect(normalizeAccessionNo('lib/2024.7')).toBe('LIB/2024.7');
  });

  it('anything else is no number', () => {
    for (const bad of ['', ' ', '-L1', 'L 1', 'বই-১', 'L-\t1', 'L_1', `L${'1'.repeat(30)}`]) {
      expect(normalizeAccessionNo(bad), bad).toBeNull();
    }
  });

  it('the counter with its prefix, six digits; just the digits with no prefix', () => {
    expect(accessionNumber('L', 123)).toBe('L-000123');
    expect(accessionNumber('LIB', 1)).toBe('LIB-000001');
    expect(accessionNumber('', 42)).toBe('000042');
    expect(accessionNumber('L', 1234567)).toBe('L-1234567');
  });
});

describe('ISBN (P2-4.3)', () => {
  it('ISBN-13 and ISBN-10 with right check digits, typed any way', () => {
    expect(normalizeIsbn('978-0-306-40615-7')).toBe('9780306406157');
    expect(normalizeIsbn('৯৭৮ ০৩০৬ ৪০৬১৫ ৭')).toBe('9780306406157');
    expect(normalizeIsbn('0-306-40615-2')).toBe('0306406152');
    expect(normalizeIsbn('0-8044-2957-x')).toBe('080442957X');
  });

  it('a wrong check digit, length or prefix is refused', () => {
    for (const bad of ['9780306406158', '0306406153', '12345', '1234567890123', 'X306406152']) {
      expect(normalizeIsbn(bad), bad).toBeNull();
    }
  });
});

describe('dates (P2-4.8)', () => {
  const today = '2026-10-21';

  it('due is the issue date plus the loan days', () => {
    expect(defaultDueOn('2026-10-01', 14)).toBe('2026-10-15');
  });

  it('an issue date from 60 days back to today; a due date from the default to a year on', () => {
    expect(issueDatesProblem(today, '2026-11-04', today, 14)).toBeNull();
    expect(issueDatesProblem('2026-08-22', '2026-09-05', today, 14)).toBeNull();
    expect(issueDatesProblem('2026-08-21', '2026-09-04', today, 14)).toBe('ISSUE_DATE');
    expect(issueDatesProblem('2026-10-22', '2026-11-05', today, 14)).toBe('ISSUE_DATE');
    expect(issueDatesProblem(today, '2026-11-03', today, 14)).toBe('DUE_DATE');
    expect(issueDatesProblem(today, '2026-12-31', today, 14)).toBeNull();
    expect(issueDatesProblem(today, '2027-10-23', today, 14)).toBe('DUE_DATE');
  });

  it('days late, and a renewal from the due date (or today once late)', () => {
    expect(daysOverdue('2026-10-15', today)).toBe(6);
    expect(daysOverdue('2026-10-21', today)).toBe(0);
    expect(daysOverdue('2026-10-30', today)).toBe(0);
    expect(renewedDueOn('2026-10-25', today, 14)).toBe('2026-11-08');
    expect(renewedDueOn('2026-10-15', today, 14)).toBe('2026-11-04');
  });
});

describe('copy states (P2-4.5)', () => {
  it('a copy on loan moves only to lost (which closes the loan)', () => {
    expect(copyStateProblem('ON_LOAN', 'LOST')).toBeNull();
    expect(copyStateProblem('ON_LOAN', 'DAMAGED')).toBe('COPY_ON_LOAN');
    expect(copyStateProblem('ON_LOAN', 'AVAILABLE')).toBe('COPY_ON_LOAN');
    expect(copyStateProblem('LOST', 'LOST')).toBe('SAME_STATE');
    expect(copyStateProblem('DAMAGED', 'AVAILABLE')).toBeNull();
  });

  it('withdrawing, and bringing a withdrawn copy back, are OWNER/ADMIN’s', () => {
    expect(stateChangeNeedsAdmin('AVAILABLE', 'WITHDRAWN')).toBe(true);
    expect(stateChangeNeedsAdmin('WITHDRAWN', 'AVAILABLE')).toBe(true);
    expect(stateChangeNeedsAdmin('AVAILABLE', 'LOST')).toBe(false);
  });
});

describe('labels', () => {
  it('a long title is cut on whole characters with an ellipsis', () => {
    expect(labelTitle('আমার বাংলা বই')).toBe('আমার বাংলা বই');
    const cut = labelTitle('ক'.repeat(50), 10);
    expect([...cut]).toHaveLength(10);
    expect(cut.endsWith('…')).toBe(true);
  });
});

describe('request schemas', () => {
  it('a title: the ISBN normalised and checked; a count or the numbers, not both', () => {
    const ok = createLibraryTitleSchema.parse({
      title: ' আমার বাংলা বই ',
      isbn: '978-0-306-40615-7',
      copies: '২',
    });
    expect(ok).toMatchObject({ title: 'আমার বাংলা বই', isbn: '9780306406157', copies: 2 });
    expect(
      createLibraryTitleSchema.safeParse({ title: 'x', isbn: '978-0-306-40615-8' }).success,
    ).toBe(false);
    expect(
      createLibraryTitleSchema.safeParse({ title: 'x', copies: 2, accessionNos: ['A-1'] }).success,
    ).toBe(false);
    expect(createLibraryTitleSchema.safeParse({ title: 'x', copies: 201 }).success).toBe(false);
    expect(
      createLibraryTitleSchema.parse({ title: 'x', accessionNos: ['a-১', 'A-2'] }).accessionNos,
    ).toEqual(['A-1', 'A-2']);
  });

  it('copies: a count or numbers, each once', () => {
    expect(addLibraryCopiesSchema.safeParse({ count: 3 }).success).toBe(true);
    expect(addLibraryCopiesSchema.safeParse({}).success).toBe(false);
    expect(addLibraryCopiesSchema.safeParse({ accessionNos: ['A-1', 'a-1'] }).success).toBe(false);
  });

  it('an issue: the number scanned, the dates typed with Bangla digits', () => {
    const v = issueLibraryLoanSchema.parse({
      accessionNo: 'l-০০০০০১',
      member: { kind: 'STUDENT', id: '0193B2A4-7C1E-7F00-9A2B-3C4D5E6F7A8B' },
      issuedOn: '২০২৬-১০-০১',
    });
    expect(v).toMatchObject({
      accessionNo: 'L-000001',
      member: { kind: 'STUDENT', id: '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b' },
      issuedOn: '2026-10-01',
      override: false,
    });
    expect(
      issueLibraryLoanSchema.safeParse({
        accessionNo: 'L-1',
        member: { kind: 'GUARDIAN', id: '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b' },
      }).success,
    ).toBe(false);
  });

  it('settings: whole numbers in range, the prefix upper case', () => {
    const base = {
      studentLoanDays: 14,
      staffLoanDays: 30,
      studentMaxLoans: 2,
      staffMaxLoans: 5,
      maxRenewals: 2,
      accessionPrefix: 'lib',
      updatedAt: null,
    };
    expect(librarySettingsSchema.parse(base).accessionPrefix).toBe('LIB');
    expect(librarySettingsSchema.safeParse({ ...base, maxRenewals: 11 }).success).toBe(false);
    expect(librarySettingsSchema.safeParse({ ...base, accessionPrefix: 'L-1' }).success).toBe(
      false,
    );
    expect(librarySettingsSchema.safeParse({ ...base, studentLoanDays: 0 }).success).toBe(false);
  });

  it('members: a roll typed with Bangla digits', () => {
    expect(libraryMembersQuerySchema.parse({ roll: '১২' }).roll).toBe(12);
  });
});
