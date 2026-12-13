import { DEFAULT_FEED_POINTS, assessmentSchemeContentSchema } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { fromContent, toContent } from '@/components/exams/scheme-form';

// FA4b: the scheme form keeps a feed's points table (bn digits typed), and nothing else gets one.
describe('the scheme form and a feed’s points table', () => {
  const content = {
    terms: [
      {
        key: 'annual',
        nameBn: 'বার্ষিক',
        nameEn: 'Annual',
        weight: 100,
        components: [
          {
            key: 'lessons',
            nameBn: 'পাঠ',
            nameEn: 'Lessons',
            kind: 'LESSON_EVAL' as const,
            fullMarks: 3,
            instances: 1,
            aggregation: 'AVERAGE' as const,
            bestN: null,
            weight: 20,
            absentRule: 'EXCLUDED' as const,
            points: { ...DEFAULT_FEED_POINTS.LESSON_EVAL },
          },
          {
            key: 'exam',
            nameBn: 'পরীক্ষা',
            nameEn: 'Exam',
            kind: 'FINAL_EXAM' as const,
            fullMarks: 100,
            instances: 1,
            aggregation: 'LATEST' as const,
            bestN: null,
            weight: 80,
            absentRule: 'ZERO' as const,
          },
        ],
      },
    ],
  };

  it('round-trips the table in Bangla digits, and saves a valid scheme', () => {
    const form = fromContent(content, 'bn');
    expect(form[0]!.components[0]!.points).toEqual({ GOOD: '৩', AVERAGE: '২', WEAK: '১' });
    expect(form[0]!.components[1]!.points).toBeNull();
    const back = toContent(form);
    expect(back).toEqual(content);
    expect(assessmentSchemeContentSchema.safeParse(back).success).toBe(true);
  });

  it('a typed point that is not a whole number is NaN, which the check names', () => {
    const form = fromContent(content, 'en');
    form[0]!.components[0]!.points = { GOOD: '3', AVERAGE: 'x', WEAK: '1' };
    const res = assessmentSchemeContentSchema.safeParse(toContent(form));
    expect(res.success).toBe(false);
  });
});
