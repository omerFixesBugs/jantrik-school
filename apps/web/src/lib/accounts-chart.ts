import type { AccountView, UpdateAccountInput } from '@jantrik/shared';

/** What the chart's account edit changes: the names (the rename form) or a switch. */
export interface AccountEditForm {
  nameBn?: string;
  nameEn?: string | null;
  isActive?: boolean;
  allowOverdraft?: boolean;
}

type AccountCopy = Pick<
  AccountView,
  'nameBn' | 'nameEn' | 'isActive' | 'allowOverdraft' | 'updatedAt'
>;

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
  return Object.keys(body).length > 0 ? { ...body, updatedAt: base.updatedAt } : null;
}
