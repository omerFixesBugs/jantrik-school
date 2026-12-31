import type { BillingInvoice, BillingView, IsoDate } from '@jantrik/shared';

/**
 * The line under an open invoice past its due date on /billing (self-serve step 5c, SS-5c.11): the
 * day the institute becomes read-only unless every overdue invoice is paid by then (the
 * institute's day: the review of #220, round 1, N1), and with a bKash claim waiting (made in time)
 * the later day and why. The API sends the day only for an open invoice past its due date (the
 * database counts the grace, from the day a back-dated invoice was written: S2), so the page shows
 * what it sends: nothing for a paid or void invoice, or where no lapse would come.
 */
export function invoiceReadOnlyNote(
  invoice: BillingInvoice,
): { key: 'invoiceReadOnly' | 'invoiceReadOnlyDelayed'; date: IsoDate } | null {
  if (invoice.status !== 'ISSUED' || invoice.readOnlyFrom === null) return null;
  return {
    key: invoice.readOnlyDelayed ? 'invoiceReadOnlyDelayed' : 'invoiceReadOnly',
    date: invoice.readOnlyFrom,
  };
}

/**
 * The `unpaid` state's line (SS-5c.11): read-only from a day ahead while still open, or since that
 * day once read-only; paying every overdue invoice lifts it at once either way.
 */
export function unpaidStanding(
  view: Pick<BillingView, 'state' | 'status' | 'readOnlyFrom'>,
): { key: 'state_unpaid' | 'state_unpaidReadOnly'; date: IsoDate } | null {
  if (view.state !== 'unpaid' || view.readOnlyFrom === null) return null;
  return {
    key: view.status === 'ARCHIVED' ? 'state_unpaidReadOnly' : 'state_unpaid',
    date: view.readOnlyFrom,
  };
}
