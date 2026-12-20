import { describe, expect, it } from 'vitest';
import { accountEdit } from './accounts-chart';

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
});
