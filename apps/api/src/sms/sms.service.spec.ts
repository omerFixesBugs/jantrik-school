import { describe, expect, it } from 'vitest';
import { maskedError, maskedPhone } from './sms.service.js';

// A platform SMS row that keeps the phone masked (a sign-up code's, a sign-up decision's) keeps the
// gateway's error with every run of 6 or more digits masked (self-serve step 6c, review round 1):
// an error that echoes the number (or the code) never sits whole beside the masked phone.

describe('maskedError', () => {
  it('masks each run of 6 or more digits, ASCII or Bangla; shorter runs and the rest kept', () => {
    expect(maskedError('refused +8801712345678 (01712345678), code 4451')).toBe(
      'refused +XXXXXXXXXXXXX (XXXXXXXXXXX), code 4451',
    );
    expect(maskedError('কোড ১২৩৪৫৬ পাঠানো যায়নি')).toBe('কোড XXXXXX পাঠানো যায়নি');
    expect(maskedError('HTTP 503 at 12:30:45')).toBe('HTTP 503 at 12:30:45');
    expect(maskedError('12345 and 123456')).toBe('12345 and XXXXXX');
  });

  it('the masked phone of the same row, for comparison', () => {
    expect(maskedPhone('+8801712345678')).toBe('+88017XXXXX678');
  });
});
