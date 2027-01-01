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

  it('masks a number written in groups (spaces, dashes, dots, brackets) of 6 or more digits in all', () => {
    expect(maskedError('refused +880 1712 345 678')).toBe('refused +XXX XXXX XXX XXX');
    expect(maskedError('to 01712-345678 failed')).toBe('to XXXXX-XXXXXX failed');
    expect(maskedError('to (017) 12.345.678')).toBe('to (XXX) XX.XXX.XXX');
    expect(maskedError('নম্বর ০১৭১২ ৩৪৫৬৭৮')).toBe('নম্বর XXXXX XXXXXX');
    // Fewer than 6 digits in all, or joined by anything else: kept.
    expect(maskedError('error 12 34, retry 5')).toBe('error 12 34, retry 5');
    expect(maskedError('HTTP 503 at 12:30:45, code 4451')).toBe('HTTP 503 at 12:30:45, code 4451');
  });

  it('the masked phone of the same row, for comparison', () => {
    expect(maskedPhone('+8801712345678')).toBe('+88017XXXXX678');
  });
});
