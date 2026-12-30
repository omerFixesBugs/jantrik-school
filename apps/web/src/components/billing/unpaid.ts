import type { BillingInvoice, BillingView, IsoDate } from '@jantrik/shared';

/**
 * The line under an open invoice past its due date on /billing (self-serve step 5c, SS-5c.11): the
 * day the institute becomes read-only if it is still unpaid, and with a bKash claim waiting (made
 * in time) the later day and why. Nothing before the due date, for a paid or void invoice, or
 * where no lapse would come (the API sends no day then).
 */
export function invoiceReadOnlyNote(
  invoice: BillingInvoice,
  today: IsoDate,
): { key: 'invoiceReadOnly' | 'invoiceReadOnlyDelayed'; date: IsoDate } | null {
  if (invoice.status !== 'ISSUED' || invoice.readOnlyFrom === null) return null;
  if (today <= invoice.dueOn) return null;
  return {
    key: invoice.readOnlyDelayed ? 'invoiceReadOnlyDelayed' : 'invoiceReadOnly',
    date: invoice.readOnlyFrom,
  };
}

/**
 * The `unpaid` state's line (SS-5c.11): read-only from a day ahead while still open, or since that
 * day once read-only; paying lifts it at once either way.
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
