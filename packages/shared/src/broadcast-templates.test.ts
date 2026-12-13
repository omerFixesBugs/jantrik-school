import { describe, expect, it } from 'vitest';
import { BROADCAST_TEMPLATE_KEYS, TEMPLATE_BLANKS, fillTemplate, smsLength } from './index.js';

// Workload item 5: the ready notice and SMS texts. A blank missing or malformed fills nothing;
// dates are in words with the language's digits; each text fits at most two SMS in English and
// three in Bangla, with a 20-character institute name in front.

describe('fillTemplate', () => {
  it('a one-day holiday and a holiday over several days, with and without a reason', () => {
    expect(fillTemplate('holiday', 'bn', { from: '2026-12-16' })).toEqual({
      title: 'ছুটির নোটিশ',
      body: '১৬ ডিসেম্বর, ২০২৬ প্রতিষ্ঠান বন্ধ থাকবে।',
    });
    expect(
      fillTemplate('holiday', 'en', { from: '2026-12-25', to: '2026-12-31', reason: 'winter' }),
    ).toEqual({
      title: 'Holiday: winter',
      body: 'The institute will be closed from 25 December 2026 to 31 December 2026 for winter.',
    });
    // The same day twice is one day.
    expect(fillTemplate('holiday', 'en', { from: '2026-12-16', to: '2026-12-16' })?.body).toBe(
      'The institute will be closed on 16 December 2026.',
    );
  });

  it('fills nothing while a blank is missing or wrong', () => {
    expect(fillTemplate('holiday', 'bn', {})).toBeNull();
    expect(fillTemplate('holiday', 'bn', { from: '16/12/2026' })).toBeNull();
    expect(fillTemplate('holiday', 'en', { from: '2026-12-20', to: '2026-12-16' })).toBeNull();
    expect(fillTemplate('exam', 'en', { from: '2027-01-10' })).toBeNull();
    expect(fillTemplate('exam', 'en', { exam: 'x'.repeat(61), from: '2027-01-10' })).toBeNull();
    expect(fillTemplate('meeting', 'en', { from: '2027-01-10', time: '25:00' })).toBeNull();
    expect(fillTemplate('fee-due', 'en', { month: '2027-1', lastDay: '2027-01-10' })).toBeNull();
  });

  it('the exam, the fees and the meeting', () => {
    expect(
      fillTemplate('exam', 'bn', { exam: ' বার্ষিক   পরীক্ষা ', from: '2026-12-01' })?.body,
    ).toBe('বার্ষিক পরীক্ষা শুরু হবে ১ ডিসেম্বর, ২০২৬। রুটিন নোটিশ বোর্ডে দেওয়া আছে।');
    expect(fillTemplate('fee-due', 'en', { month: '2027-01', lastDay: '2027-01-10' })).toEqual({
      title: 'Fees for January 2027',
      body: 'Please pay the fees for January 2027 by 10 January 2027.',
    });
    expect(
      fillTemplate('meeting', 'en', { from: '2027-01-09', time: '10:30', topic: 'results' })?.body,
    ).toBe("Guardians' meeting on 9 January 2027 at 10:30 about results. Please attend.");
    expect(fillTemplate('meeting', 'bn', { from: '2027-01-09', time: '10:30' })?.body).toContain(
      '১০:৩০',
    );
  });

  it('every template, filled to the longest, stays a short SMS', () => {
    const longest = {
      from: '2027-09-28',
      to: '2027-09-30',
      month: '2027-09',
      lastDay: '2027-09-30',
      time: '10:30',
      reason: 'x'.repeat(20),
      exam: 'x'.repeat(20),
      topic: 'x'.repeat(20),
    };
    for (const key of BROADCAST_TEMPLATE_KEYS) {
      for (const lang of ['bn', 'en'] as const) {
        const filled = fillTemplate(key, lang, longest);
        expect(filled, `${key} ${lang}`).not.toBeNull();
        const sms = smsLength(`${'ক'.repeat(20)}: ${filled!.body}`);
        expect(sms.segments, `${key} ${lang}`).toBeLessThanOrEqual(lang === 'en' ? 2 : 3);
      }
      expect(TEMPLATE_BLANKS[key].some((b) => b.required)).toBe(true);
    }
  });
});
