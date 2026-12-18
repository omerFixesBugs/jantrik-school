import { describe, expect, it } from 'vitest';
import {
  conversionPercent,
  followUpBucket,
  followUpRange,
  isLiveLeadStage,
  leadStageProblem,
  splitLeadName,
  stageAfterContact,
} from './admission-leads.js';
import {
  admissionLeadContactSchema,
  admissionLeadProgressSchema,
  admissionLeadReportQuerySchema,
  createAdmissionLeadSchema,
  orderAdmissionLeadSourcesSchema,
  updateAdmissionLeadSchema,
} from './admission-leads-schema.js';

const ID = '0193f2a0-1111-7000-8000-000000000001';
/** The copy an edit or a stage change was made on (review of #163, S2). */
const SEEN = '2026-10-21T04:30:00.123Z';

describe('lead stages (P2-3.3, P2-3.4)', () => {
  it('a contact moves a new lead on, a visit to VISITED; a chosen stage wins', () => {
    expect(stageAfterContact('NEW', 'CALL')).toBe('CONTACTED');
    expect(stageAfterContact('NEW', 'MESSAGE')).toBe('CONTACTED');
    expect(stageAfterContact('NEW', 'VISIT')).toBe('VISITED');
    expect(stageAfterContact('CONTACTED', 'VISIT')).toBe('VISITED');
    expect(stageAfterContact('CONTACTED', 'CALL')).toBe('CONTACTED');
    expect(stageAfterContact('VISITED', 'CALL')).toBe('VISITED');
    // A lost lead stays lost unless the contact says otherwise (they called back).
    expect(stageAfterContact('LOST', 'CALL')).toBe('LOST');
    expect(stageAfterContact('LOST', 'CALL', 'CONTACTED')).toBe('CONTACTED');
    expect(stageAfterContact('VISITED', 'CALL', 'LOST')).toBe('LOST');
  });

  it('APPLIED only by converting; a closed lead is closed; LOST needs a reason', () => {
    expect(leadStageProblem('NEW', 'APPLIED', null)).toBe('APPLIED_BY_CONVERT');
    expect(leadStageProblem('APPLIED', 'NEW', null)).toBe('LEAD_APPLIED');
    expect(leadStageProblem('CONTACTED', 'LOST', null)).toBe('LOST_REASON_REQUIRED');
    expect(leadStageProblem('CONTACTED', 'LOST', 'ভর্তি হয়েছে অন্য স্কুলে')).toBeNull();
    // Back from LOST is allowed (the API runs the duplicate check again).
    expect(leadStageProblem('LOST', 'CONTACTED', null)).toBeNull();
    expect(isLiveLeadStage('VISITED')).toBe(true);
    expect(isLiveLeadStage('LOST')).toBe(false);
    expect(isLiveLeadStage('APPLIED')).toBe(false);
  });
});

describe('follow-ups (P2-3.5)', () => {
  const today = '2027-01-01';
  it('buckets a date from the institute’s today, across a month and a year', () => {
    expect(followUpBucket(null, today)).toBe('none');
    expect(followUpBucket('2026-12-31', today)).toBe('overdue');
    expect(followUpBucket(today, today)).toBe('today');
    expect(followUpBucket('2027-01-07', today)).toBe('week');
    expect(followUpBucket('2027-01-08', today)).toBe('later');
  });

  it('the filters’ ranges, both ends included', () => {
    expect(followUpRange('overdue', today)).toEqual({ from: null, to: '2026-12-31' });
    expect(followUpRange('today', today)).toEqual({ from: today, to: today });
    expect(followUpRange('week', '2026-12-28')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    expect(followUpRange('none', today)).toBe('none');
  });
});

describe('the report and the pre-fill', () => {
  it('conversion is APPLIED ÷ all with one decimal, none without leads', () => {
    expect(conversionPercent(1, 3)).toBe(33.3);
    expect(conversionPercent(2, 3)).toBe(66.7);
    expect(conversionPercent(0, 5)).toBe(0);
    expect(conversionPercent(0, 0)).toBeNull();
  });

  it('a Bangla name pre-fills the Bangla name, anything else the English one', () => {
    expect(splitLeadName('রাফি আহমেদ')).toEqual({ bn: 'রাফি আহমেদ', en: '' });
    expect(splitLeadName(' Rafi Ahmed ')).toEqual({ bn: '', en: 'Rafi Ahmed' });
    expect(splitLeadName(null)).toEqual({ bn: '', en: '' });
  });
});

describe('lead schemas', () => {
  const lead = {
    childName: '  রাফি  ',
    phone: '০১৭১১-০০০১২৩',
    classLevelId: ID,
    sourceId: ID,
  };

  it('a lead: the phone normalised (Bangla digits too), names trimmed, empties null', () => {
    const v = createAdmissionLeadSchema.parse({ ...lead, guardianName: '', note: '' });
    expect(v).toMatchObject({
      childName: 'রাফি',
      phone: '+8801711000123',
      guardianName: null,
      note: null,
      cycleId: null,
      counselorUserId: null,
      nextFollowUpOn: null,
    });
    expect(
      createAdmissionLeadSchema.parse({ ...lead, nextFollowUpOn: '২০২৭-০১-০৫' }).nextFollowUpOn,
    ).toBe('2027-01-05');
    expect(createAdmissionLeadSchema.safeParse({ ...lead, phone: '12345' }).success).toBe(false);
    expect(createAdmissionLeadSchema.safeParse({ ...lead, childName: '   ' }).success).toBe(false);
    expect(createAdmissionLeadSchema.safeParse({ ...lead, childName: 'a\nb' }).success).toBe(false);
    expect(createAdmissionLeadSchema.safeParse({ ...lead, stage: 'APPLIED' }).success).toBe(false);
    expect(
      createAdmissionLeadSchema.safeParse({ ...lead, nextFollowUpOn: '2027-02-30' }).success,
    ).toBe(false);
    // An edit never sets the stage.
    expect(updateAdmissionLeadSchema.safeParse({ stage: 'LOST', updatedAt: SEEN }).success).toBe(
      false,
    );
    expect(updateAdmissionLeadSchema.parse({ counselorUserId: null, updatedAt: SEEN })).toEqual({
      counselorUserId: null,
      updatedAt: SEEN,
    });
    // Without the copy it was made on, an edit is refused.
    expect(updateAdmissionLeadSchema.safeParse({ counselorUserId: null }).success).toBe(false);
  });

  it('a contact needs a note; LOST needs a reason; APPLIED is never chosen', () => {
    const contact = { kind: 'CALL', note: 'ফোন ধরেনি' };
    expect(admissionLeadContactSchema.parse(contact)).toMatchObject({
      kind: 'CALL',
      note: 'ফোন ধরেনি',
      lostReason: null,
      nextFollowUpOn: null,
    });
    expect(admissionLeadContactSchema.safeParse({ kind: 'CALL' }).success).toBe(false);
    expect(admissionLeadContactSchema.safeParse({ ...contact, stage: 'LOST' }).success).toBe(false);
    expect(
      admissionLeadContactSchema.safeParse({ ...contact, stage: 'LOST', lostReason: 'দূরে' })
        .success,
    ).toBe(true);
    expect(admissionLeadContactSchema.safeParse({ ...contact, stage: 'APPLIED' }).success).toBe(
      false,
    );
    expect(admissionLeadContactSchema.safeParse({ ...contact, at: 'yesterday' }).success).toBe(
      false,
    );
  });

  it('progress changes something; null clears the follow-up; LOST needs a reason', () => {
    expect(admissionLeadProgressSchema.safeParse({ updatedAt: SEEN }).success).toBe(false);
    expect(
      admissionLeadProgressSchema.parse({ nextFollowUpOn: null, updatedAt: SEEN }),
    ).toMatchObject({ nextFollowUpOn: null });
    expect(admissionLeadProgressSchema.safeParse({ nextFollowUpOn: null }).success).toBe(false);
    expect(admissionLeadProgressSchema.safeParse({ stage: 'LOST', updatedAt: SEEN }).success).toBe(
      false,
    );
    expect(
      admissionLeadProgressSchema.safeParse({ stage: 'APPLIED', updatedAt: SEEN }).success,
    ).toBe(false);
  });

  it('the report range: in order, at most 366 days', () => {
    expect(
      admissionLeadReportQuerySchema.safeParse({ from: '2027-01-01', to: '2027-12-31' }).success,
    ).toBe(true);
    expect(
      admissionLeadReportQuerySchema.safeParse({ from: '2027-01-01', to: '2028-01-02' }).success,
    ).toBe(false);
    expect(
      admissionLeadReportQuerySchema.safeParse({ from: '2027-02-01', to: '2027-01-31' }).success,
    ).toBe(false);
  });

  it('a source order lists each source once', () => {
    expect(orderAdmissionLeadSourcesSchema.safeParse({ ids: [ID, ID] }).success).toBe(false);
    expect(orderAdmissionLeadSourcesSchema.parse({ ids: [ID.toUpperCase()] }).ids).toEqual([ID]);
  });
});
