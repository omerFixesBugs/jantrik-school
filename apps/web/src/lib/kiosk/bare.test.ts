import { describe, expect, it } from 'vitest';
import { isBarePath } from './bare';

describe('isBarePath', () => {
  it('only the kiosk itself drops the shell', () => {
    expect(isBarePath('/attendance/kiosk/3f1c2a9e-0000-4000-8000-000000000001')).toBe(true);
    expect(isBarePath('/attendance/kiosk/abc/')).toBe(true);
    for (const p of [
      '/attendance/kiosk',
      '/attendance/kiosk/',
      '/attendance/kiosk/abc/assign',
      '/attendance/devices',
      '/dashboard',
    ]) {
      expect(isBarePath(p), p).toBe(false);
    }
  });
});
