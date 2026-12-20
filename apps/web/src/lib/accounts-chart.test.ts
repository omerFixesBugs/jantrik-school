import { describe, expect, it } from 'vitest';
import { accountEdit, rebaseNames } from './accounts-chart';

describe('the chart’s account edit', () => {
  const updatedAt = '2026-12-20T04:05:06.789Z';
  const base = {
    nameBn: 'ভাড়া',
    nameEn: 'Rent',
    isActive: true,
    allowOverdraft: false,
    updatedAt,
  };

  it('sends only what changed from the copy the form opened on, with its updatedAt', () => {
    expect(accountEdit(base, { nameBn: 'ঘর ভাড়া', nameEn: 'Rent' })).toEqual({
      nameBn: 'ঘর ভাড়া',
      updatedAt,
    });
    expect(accountEdit(base, { nameBn: 'ভাড়া', nameEn: 'House rent' })).toEqual({
      nameEn: 'House rent',
      updatedAt,
    });
    expect(accountEdit(base, { isActive: false })).toEqual({ isActive: false, updatedAt });
    expect(accountEdit(base, { allowOverdraft: true })).toEqual({
      allowOverdraft: true,
      updatedAt,
    });
  });

  it('names are trimmed and an empty English name is none; nothing changed is null', () => {
    expect(accountEdit(base, { nameBn: ' ভাড়া ', nameEn: ' Rent ' })).toBeNull();
    expect(accountEdit(base, { nameBn: 'ভাড়া', nameEn: '  ' })).toEqual({
      nameEn: null,
      updatedAt,
    });
    expect(accountEdit({ ...base, nameEn: null }, { nameBn: 'ভাড়া', nameEn: '' })).toBeNull();
    expect(accountEdit(base, { isActive: true, allowOverdraft: false })).toBeNull();
    expect(accountEdit(base, {})).toBeNull();
  });

  it('Reload (after 409 STALE) moves the form onto the latest copy: only what was typed is sent', () => {
    // Review round 1 of #175. Browser 2 opened on B1/E1 and typed E2; browser 1 saved B2 meanwhile.
    const v1 = { ...base, nameBn: 'B1', nameEn: 'E1' };
    const v2 = { ...v1, nameBn: 'B2', updatedAt: '2026-12-20T04:05:07.000Z' };
    const names = rebaseNames(v1, v2, { nameBn: 'B1', nameEn: 'E2' });
    expect(names).toEqual({ nameBn: 'B2', nameEn: 'E2' });
    expect(accountEdit(v2, names)).toEqual({ nameEn: 'E2', updatedAt: v2.updatedAt });
    // A field typed here keeps the typed text, even where the other person changed it too.
    expect(rebaseNames(v1, v2, { nameBn: 'B3', nameEn: 'E1' })).toEqual({
      nameBn: 'B3',
      nameEn: 'E1',
    });
    // Untouched (spaces aside) follows the latest copy, a cleared English name included.
    expect(rebaseNames(v1, { ...v1, nameEn: null }, { nameBn: ' B1 ', nameEn: 'E1 ' })).toEqual({
      nameBn: 'B1',
      nameEn: null,
    });
    expect(rebaseNames({ ...v1, nameEn: null }, v2, { nameBn: 'B1', nameEn: '  ' })).toEqual({
      nameBn: 'B2',
      nameEn: 'E1',
    });
  });
});
