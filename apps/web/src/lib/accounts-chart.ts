import {
  CASH_FLOW_CLASSES,
  type AccountView,
  type CashFlowClass,
  type UpdateAccountInput,
} from '@jantrik/shared';

/**
 * What the chart's account edit changes: the names (the rename form), a switch, or the "Cash
 * flow" choice (phase 2 item 7c; null: the default rule).
 */
export interface AccountEditForm {
  nameBn?: string;
  nameEn?: string | null;
  isActive?: boolean;
  allowOverdraft?: boolean;
  cashFlowClass?: CashFlowClass | null;
}

type AccountCopy = Pick<
  AccountView,
  'nameBn' | 'nameEn' | 'isActive' | 'allowOverdraft' | 'updatedAt'
> &
  Partial<Pick<AccountView, 'cashFlowClass'>>;

/**
 * The body of PATCH /accounts/chart/:id (review of #170): only what differs from the copy the form
 * opened on (names trimmed, an empty English name is none), with that copy's `updatedAt`, so a
 * change someone made meanwhile is 409 STALE instead of undone. Null when nothing changed.
 */
export function accountEdit(base: AccountCopy, form: AccountEditForm): UpdateAccountInput | null {
  const body: AccountEditForm = {};
  if (form.nameBn !== undefined && form.nameBn.trim() !== base.nameBn) {
    body.nameBn = form.nameBn.trim();
  }
  if (form.nameEn !== undefined) {
    const nameEn = form.nameEn?.trim() || null;
    if (nameEn !== base.nameEn) body.nameEn = nameEn;
  }
  if (form.isActive !== undefined && form.isActive !== base.isActive) {
    body.isActive = form.isActive;
  }
  if (form.allowOverdraft !== undefined && form.allowOverdraft !== base.allowOverdraft) {
    body.allowOverdraft = form.allowOverdraft;
  }
  if (form.cashFlowClass !== undefined && form.cashFlowClass !== (base.cashFlowClass ?? null)) {
    body.cashFlowClass = form.cashFlowClass;
  }
  return Object.keys(body).length > 0 ? { ...body, updatedAt: base.updatedAt } : null;
}

/** The "Cash flow" select's value as a class: empty (the default rule) or anything else is null. */
export function cashFlowChoice(value: string): CashFlowClass | null {
  return (CASH_FLOW_CLASSES as readonly string[]).includes(value) ? (value as CashFlowClass) : null;
}

/** An account's names, as the rename form holds them. */
export interface AccountNames {
  nameBn: string;
  nameEn: string | null;
}

/**
 * The rename form moved onto the latest copy (Reload after 409 STALE; review round 1 of #175): a
 * name still as the form opened it (`was`, spaces aside) takes the latest copy's value, and a name
 * the person typed keeps what they typed. Saving then sends only what they typed, so the other
 * person's change is never undone by a field nobody touched here.
 */
export function rebaseNames(
  was: AccountNames,
  latest: AccountNames,
  typed: AccountNames,
): AccountNames {
  const nameEn = typed.nameEn?.trim() || null;
  return {
    nameBn: typed.nameBn.trim() === was.nameBn ? latest.nameBn : typed.nameBn,
    nameEn: nameEn === was.nameEn ? latest.nameEn : typed.nameEn,
  };
}

/** The names as the rename form's fields hold them (an English name left empty is ''). */
export interface NamesText {
  nameBn: string;
  nameEn: string;
}

/** An account as the rename form needs it. */
export type RenameCopy = AccountCopy & { id: string };

/**
 * The chart's open rename form (review round 2 of #175). One invariant: `names` (what the fields
 * hold) and `base` (the copy whose `updatedAt` a Save sends) always come from one snapshot, and
 * each snapshot has a `key` never used before, which remounts the editor.
 */
export interface RenameForm<A extends RenameCopy> {
  base: A;
  names: NamesText;
  key: number;
  /** A Save answered 409 STALE: the copy changed since it was taken. */
  stale: boolean;
  /** A Reload is under way (its button disabled; a second one is not started). */
  reloading: boolean;
  /**
   * A Save is under way: the form stays open until its reply (Cancel and Rename on another row
   * wait), so a 409 STALE is always shown in it (review round 3 of #175).
   */
  saving: boolean;
}

export interface RenameState<A extends RenameCopy> {
  form: RenameForm<A> | null;
  /** The next snapshot's key: it only grows, so a key is never used twice. */
  nextKey: number;
}

/**
 * `open`: Rename on a row (on the row already open it does nothing: the form stays on its own
 * copy, what was typed kept; while a Save is under way neither). `type`: the fields changed.
 * `saveStart` / `saveEnd`: a Save and its reply; `stale`: it was 409 STALE. `reloadStart` /
 * `reloaded`: Reload, with the account as it is now (null: gone). `removed`: an account deleted
 * (its form closes). Every other action names the snapshot (`key`) it is for and is dropped once
 * that snapshot is gone.
 */
export type RenameAction<A extends RenameCopy> =
  | { type: 'open'; account: A }
  | { type: 'type'; key: number; names: NamesText }
  | { type: 'saveStart'; key: number }
  | { type: 'saveEnd'; key: number }
  | { type: 'stale'; key: number }
  | { type: 'reloadStart'; key: number }
  | { type: 'reloaded'; key: number; latest: A | null }
  | { type: 'close'; key: number }
  | { type: 'removed'; id: string };

export function closedRename<A extends RenameCopy>(): RenameState<A> {
  return { form: null, nextKey: 1 };
}

const namesText = (a: AccountNames): NamesText => ({ nameBn: a.nameBn, nameEn: a.nameEn ?? '' });

export function renameReducer<A extends RenameCopy>(
  state: RenameState<A>,
  action: RenameAction<A>,
): RenameState<A> {
  const { form } = state;
  /** A new snapshot: its base and its names together, under a key never used before. */
  const snapshot = (base: A, names: NamesText): RenameState<A> => ({
    form: { base, names, key: state.nextKey, stale: false, reloading: false, saving: false },
    nextKey: state.nextKey + 1,
  });
  if (action.type === 'open') {
    if (form?.base.id === action.account.id || form?.saving) return state;
    return snapshot(action.account, namesText(action.account));
  }
  if (action.type === 'removed') {
    return form?.base.id === action.id ? { ...state, form: null } : state;
  }
  if (!form || form.key !== action.key) return state;
  switch (action.type) {
    case 'type':
      return { ...state, form: { ...form, names: action.names } };
    case 'saveStart':
      return form.saving ? state : { ...state, form: { ...form, saving: true } };
    case 'saveEnd':
      return form.saving ? { ...state, form: { ...form, saving: false } } : state;
    case 'stale':
      return form.stale ? state : { ...state, form: { ...form, stale: true } };
    case 'reloadStart':
      return form.reloading || form.saving
        ? state
        : { ...state, form: { ...form, reloading: true } };
    case 'reloaded': {
      if (!form.reloading) return state;
      const { latest } = action;
      if (!latest) return { ...state, form: null };
      // The names as they are now (typing during the Reload kept), rebased onto the latest copy.
      return snapshot(latest, namesText(rebaseNames(form.base, latest, form.names)));
    }
    case 'close':
      return form.saving ? state : { ...state, form: null };
  }
}
