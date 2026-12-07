import {
  BAZAR_LIMITS,
  BAZAR_MAX_PHOTOS,
  addDays,
  addMonths,
  type BazarDayView,
  type BazarEntryView,
  type BazarMethod,
  type IsoDate,
} from '@jantrik/shared';

// The bazar ledger's screen rules (build program item 8, docs/plans/bazar-ledger.md), apart from
// the components so they are tested without a browser.

/** Query keys: under 'boarding', so the area's one invalidation refreshes the ledger too. */
export const bazarKeys = {
  day: (tenant: string | undefined, date: string) =>
    ['boarding', 'bazar', 'day', tenant, date] as const,
  month: (tenant: string | undefined, month: string) =>
    ['boarding', 'bazar', 'month', tenant, month] as const,
  entry: (tenant: string | undefined, id: string) =>
    ['boarding', 'bazar', 'entry', tenant, id] as const,
  buyers: (tenant: string | undefined) => ['boarding', 'bazar', 'buyers', tenant] as const,
};

/**
 * The day screen's ‹ and ›: the day before while it is inside the window (older days are read on
 * the month's ledger), the day after up to today. Null when there is none.
 */
export function dayNeighbours(view: Pick<BazarDayView, 'date' | 'today' | 'window'>): {
  prev: IsoDate | null;
  next: IsoDate | null;
} {
  const prev = addDays(view.date, -1);
  const next = addDays(view.date, 1);
  return {
    prev: prev >= view.window.from ? prev : null,
    next: next <= view.today ? next : null,
  };
}

/** The month screen's ‹ and ›: any month before, none after this one. */
export function monthNeighbours(
  month: string,
  today: IsoDate,
): { prev: string; next: string | null } {
  const next = addMonths(month, 1);
  return { prev: addMonths(month, -1), next: next <= today.slice(0, 7) ? next : null };
}

/** The month's spending per meal served, in whole paisa (rounded); null with no meal. */
export function costPerMeal(totalPaisa: number, meals: number | null | undefined): number | null {
  if (!meals || meals <= 0) return null;
  return Math.round(totalPaisa / meals);
}

/** A bar's width on the month's "by category" list: its share of the largest, in percent. */
export function barPercent(value: number, largest: number): number {
  if (largest <= 0 || value <= 0) return 0;
  return Math.max(2, Math.round((value / largest) * 100));
}

export type BazarBuyerChoice = { kind: 'staff'; userId: string } | { kind: 'name'; name: string };

export interface BazarFormState {
  amountPaisa: number | null;
  items: string;
  buyer: BazarBuyerChoice;
  method: BazarMethod;
  reference: string;
}

/** What still keeps the form from being sent (checked again by the API), or null. */
export function bazarFormProblem(
  form: BazarFormState,
): 'amount' | 'items' | 'buyer' | 'reference' | null {
  if (form.amountPaisa === null || form.amountPaisa <= 0) return 'amount';
  const items = form.items.trim();
  if (items === '' || items.length > BAZAR_LIMITS.items) return 'items';
  if (form.buyer.kind === 'staff' ? form.buyer.userId === '' : form.buyer.name.trim() === '') {
    return 'buyer';
  }
  if (form.method === 'CASH' && form.reference.trim() !== '') return 'reference';
  return null;
}

/** The request body for POST /boarding/bazar/entries. */
export function bazarEntryBody(
  form: BazarFormState & { spentOn: IsoDate; category: string; shopName: string; note: string },
  clientRequestId: string,
) {
  return {
    clientRequestId,
    spentOn: form.spentOn,
    category: form.category,
    items: form.items,
    amountPaisa: form.amountPaisa,
    method: form.method,
    reference: form.method === 'CASH' ? null : form.reference.trim() || null,
    buyerUserId: form.buyer.kind === 'staff' ? form.buyer.userId : null,
    buyerName: form.buyer.kind === 'name' ? form.buyer.name : null,
    shopName: form.shopName,
    note: form.note,
  };
}

/** May one more memo photo be added to this entry (by this person, now)? */
export const canAddPhoto = (entry: Pick<BazarEntryView, 'canChange' | 'photos' | 'status'>) =>
  entry.status === 'ACTIVE' && entry.canChange && entry.photos.length < BAZAR_MAX_PHOTOS;

/** A memo photo chosen on the form, waiting to be sent after the entry is saved. */
export interface PendingPhoto {
  key: string;
  file: File;
  /** Kept across retries: the API stores a photo once per request id (BZ-11). */
  requestId: string;
  state: 'waiting' | 'sending' | 'done' | 'failed';
}

/**
 * Sends the photos not yet stored, one at a time (a phone on a slow line, and a 5 MB cap per
 * request), and reports each state change. A failed one stays failed for a retry with the same
 * request id; the others still go. Returns true when every photo is stored.
 */
export async function sendPendingPhotos(
  photos: readonly PendingPhoto[],
  send: (photo: PendingPhoto) => Promise<void>,
  onChange: (key: string, state: PendingPhoto['state']) => void,
): Promise<boolean> {
  let ok = true;
  for (const photo of photos) {
    if (photo.state === 'done') continue;
    onChange(photo.key, 'sending');
    try {
      await send(photo);
      onChange(photo.key, 'done');
    } catch {
      ok = false;
      onChange(photo.key, 'failed');
    }
  }
  return ok;
}

/** A person's name in the UI's language: the Bangla one in Bangla when set. */
export function bazarPersonName(
  p: { name: string; nameBn: string | null },
  locale: 'bn' | 'en',
): string {
  return (locale === 'bn' ? p.nameBn || p.name : p.name || p.nameBn) ?? '';
}
