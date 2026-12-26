import { describe, expect, it } from 'vitest';
import {
  accountEdit,
  cashFlowChoice,
  closedRename,
  rebaseNames,
  renameReducer,
  type RenameAction,
  type RenameState,
} from './accounts-chart';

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

/**
 * Review round 2 of #175: the rename form's names and its base (whose `updatedAt` is sent) always
 * come from one snapshot, and each snapshot has a key never used before (the editor remounts).
 */
describe('the rename form (renameReducer)', () => {
  const id = '0190a3b2-1c2d-7e3f-8a4b-5c6d7e8f9a0b';
  const v1 = {
    id,
    nameBn: 'B1',
    nameEn: 'E1' as string | null,
    isActive: true,
    allowOverdraft: false,
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  type Copy = typeof v1;
  const v2: Copy = { ...v1, nameBn: 'B2', updatedAt: '2026-12-20T00:00:01.000Z' };
  const v3: Copy = { ...v2, nameEn: 'E3', updatedAt: '2026-12-20T00:00:02.000Z' };
  const step = (s: RenameState<Copy>, a: RenameAction<Copy>) => renameReducer(s, a);
  const keyOf = (s: RenameState<Copy>) => s.form!.key;
  /** What Save sends: the form's names, as the editor hands them, from the form's base. */
  const payload = (s: RenameState<Copy>) =>
    accountEdit(s.form!.base, {
      nameBn: s.form!.names.nameBn.trim(),
      nameEn: s.form!.names.nameEn.trim() || null,
    });
  /** Opened on `account`, the English name typed as `nameEn`. */
  const typedOn = (account: Copy, nameEn: string) => {
    const s = step(closedRename<Copy>(), { type: 'open', account });
    return step(s, { type: 'type', key: keyOf(s), names: { nameBn: 'B1', nameEn } });
  };

  it('round 1: STALE, then Reload: the form moves onto the latest copy; only what was typed is sent', () => {
    let s = typedOn(v1, 'E2');
    const k1 = keyOf(s);
    s = step(s, { type: 'stale', key: k1 });
    expect(s.form).toMatchObject({ stale: true });
    s = step(s, { type: 'reloadStart', key: k1 });
    s = step(s, { type: 'reloaded', key: k1, latest: v2 });
    expect(s.form).toMatchObject({
      base: v2,
      names: { nameBn: 'B2', nameEn: 'E2' },
      stale: false,
      reloading: false,
    });
    expect(keyOf(s)).toBeGreaterThan(k1);
    expect(payload(s)).toEqual({ nameEn: 'E2', updatedAt: v2.updatedAt });
  });

  it('case 7: Rename again on the open row (after STALE, or after any refetch) keeps the form on its own copy', () => {
    let s = typedOn(v1, 'E2');
    const before = s;
    s = step(s, { type: 'open', account: v2 });
    expect(s).toBe(before);
    // Sent from v1, the copy the names came from: the API answers STALE, never undoing B2.
    expect(payload(s)).toEqual({ nameEn: 'E2', updatedAt: v1.updatedAt });
    s = step(s, { type: 'stale', key: keyOf(s) });
    expect(step(s, { type: 'open', account: v2 })).toBe(s);
    // Closed, then opened again: fresh from the snapshot given, with a key never used before.
    const k = keyOf(s);
    s = step(s, { type: 'close', key: k });
    expect(s.form).toBeNull();
    s = step(s, { type: 'open', account: v2 });
    expect(s.form).toMatchObject({ base: v2, names: { nameBn: 'B2', nameEn: 'E1' } });
    expect(keyOf(s)).toBeGreaterThan(k);
  });

  it('case 8: a double Reload with a write between the refetches: one result is taken, the other dropped', () => {
    for (const [first, second] of [
      [v2, v3],
      [v3, v2],
    ] as const) {
      let s = step(closedRename<Copy>(), { type: 'open', account: v1 });
      const k1 = keyOf(s);
      s = step(s, { type: 'type', key: k1, names: { nameBn: 'B9', nameEn: 'E1' } });
      s = step(s, { type: 'stale', key: k1 });
      s = step(s, { type: 'reloadStart', key: k1 });
      const reloading = s;
      expect(step(s, { type: 'reloadStart', key: k1 })).toBe(reloading);
      s = step(s, { type: 'reloaded', key: k1, latest: first });
      const taken = s;
      expect(step(s, { type: 'reloaded', key: k1, latest: second })).toBe(taken);
      expect(s.form!.base).toBe(first);
      // The base and the names are of one snapshot: only the typed Bangla name is sent.
      expect(payload(s)).toEqual({ nameBn: 'B9', updatedAt: first.updatedAt });
    }
  });

  it('Reload twice in a row (STALE again after the first): still only what was typed', () => {
    let s = typedOn(v1, 'E2');
    s = step(s, { type: 'stale', key: keyOf(s) });
    s = step(s, { type: 'reloadStart', key: keyOf(s) });
    s = step(s, { type: 'reloaded', key: keyOf(s), latest: v2 });
    const v4: Copy = { ...v2, nameBn: 'B4', updatedAt: '2026-12-20T00:00:04.000Z' };
    s = step(s, { type: 'stale', key: keyOf(s) });
    s = step(s, { type: 'reloadStart', key: keyOf(s) });
    s = step(s, { type: 'reloaded', key: keyOf(s), latest: v4 });
    expect(s.form).toMatchObject({ base: v4, names: { nameBn: 'B4', nameEn: 'E2' } });
    expect(payload(s)).toEqual({ nameEn: 'E2', updatedAt: v4.updatedAt });
  });

  it('typing while a Reload is under way is kept: the rebase reads the names when it lands', () => {
    let s = typedOn(v1, 'E2');
    const k1 = keyOf(s);
    s = step(s, { type: 'reloadStart', key: k1 });
    s = step(s, { type: 'type', key: k1, names: { nameBn: 'B1', nameEn: 'E2 more' } });
    s = step(s, { type: 'reloaded', key: k1, latest: v2 });
    expect(s.form!.names).toEqual({ nameBn: 'B2', nameEn: 'E2 more' });
    expect(payload(s)).toEqual({ nameEn: 'E2 more', updatedAt: v2.updatedAt });
  });

  it('anything from an older snapshot is dropped; an account gone meanwhile closes the form', () => {
    let s = typedOn(v1, 'E2');
    const k1 = keyOf(s);
    s = step(s, { type: 'reloadStart', key: k1 });
    s = step(s, { type: 'reloaded', key: k1, latest: v2 });
    const now = s;
    for (const late of [
      { type: 'type', key: k1, names: { nameBn: 'x', nameEn: 'y' } },
      { type: 'stale', key: k1 },
      { type: 'reloadStart', key: k1 },
      { type: 'close', key: k1 },
    ] as RenameAction<Copy>[]) {
      expect(step(s, late)).toBe(now);
    }
    // A Reload that never started is not taken either.
    expect(step(s, { type: 'reloaded', key: keyOf(s), latest: v3 })).toBe(now);
    s = step(s, { type: 'reloadStart', key: keyOf(s) });
    expect(step(s, { type: 'reloaded', key: keyOf(s), latest: null }).form).toBeNull();
  });

  it('a Save under way keeps its form open (Cancel, Rename on another row wait), so its STALE is always shown', () => {
    // Review round 3 of #175: a form closed before the reply dropped the 409 without a word.
    const other: Copy = { ...v1, id: '0190a3b2-1c2d-7e3f-8a4b-5c6d7e8f9a0c' };
    let s = typedOn(v1, 'E2');
    const k = keyOf(s);
    s = step(s, { type: 'saveStart', key: k });
    const saving = s;
    expect(s.form).toMatchObject({ saving: true });
    expect(step(s, { type: 'close', key: k })).toBe(saving);
    expect(step(s, { type: 'open', account: other })).toBe(saving);
    expect(step(s, { type: 'reloadStart', key: k })).toBe(saving);
    s = step(s, { type: 'stale', key: k });
    s = step(s, { type: 'saveEnd', key: k });
    expect(s.form).toMatchObject({ base: v1, stale: true, saving: false });
    // Once the reply is in, both work again.
    expect(step(s, { type: 'close', key: k }).form).toBeNull();
    expect(step(s, { type: 'open', account: other }).form!.base).toBe(other);
  });

  it('the open row deleted: the form closes', () => {
    const s = typedOn(v1, 'E2');
    expect(step(s, { type: 'removed', id: '0190a3b2-1c2d-7e3f-8a4b-5c6d7e8f9a0c' })).toBe(s);
    expect(step(s, { type: 'removed', id }).form).toBeNull();
  });
});

describe('the chart’s “Cash flow” choice (phase 2 item 7c, through #175’s version check)', () => {
  const updatedAt = '2026-12-20T04:05:06.789Z';
  const base = {
    nameBn: 'কর্মীদের অগ্রিম',
    nameEn: 'Staff advances',
    isActive: true,
    allowOverdraft: false,
    cashFlowClass: null,
    updatedAt,
  };

  it('sends only the class with the copy’s updatedAt; the class it has already is nothing', () => {
    expect(accountEdit(base, { cashFlowClass: 'INVESTING' })).toEqual({
      cashFlowClass: 'INVESTING',
      updatedAt,
    });
    expect(accountEdit({ ...base, cashFlowClass: 'INVESTING' }, { cashFlowClass: null })).toEqual({
      cashFlowClass: null,
      updatedAt,
    });
    expect(accountEdit(base, { cashFlowClass: null })).toBeNull();
    expect(
      accountEdit({ ...base, cashFlowClass: 'FINANCING' }, { cashFlowClass: 'FINANCING' }),
    ).toBeNull();
  });

  it('the select’s value: empty is the default rule (null), a class is itself', () => {
    expect(cashFlowChoice('')).toBeNull();
    expect(cashFlowChoice('OPERATING')).toBe('OPERATING');
    expect(cashFlowChoice('INVESTING')).toBe('INVESTING');
    expect(cashFlowChoice('FINANCING')).toBe('FINANCING');
    expect(cashFlowChoice('OTHER')).toBeNull();
  });
});
