import type { AdmissionLeadDetail, AdmissionLeadSettableStage } from '@jantrik/shared';
import { idPart } from '@/lib/documents/ids';

/**
 * An id from the address (`/admission/leads/[id]`, `?lead=`): a UUID, else null. A page
 * shows "not found" for null and calls no API, so `?lead=../../students/x` can never become
 * another API path (the screens put every id into a path through idPart(); the test scans them).
 */
export function idParam(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  try {
    return idPart(raw);
  } catch {
    return null;
  }
}

type ProgressForm = { stage: AdmissionLeadSettableStage; lostReason: string; nextOn: string };

/**
 * The stage-and-follow-up dialog's request: only what the person changed (review of #163, S1/S2).
 * An overdue lead's date is not sent back unless changed, so a stage change never trips over it;
 * null when nothing changed (the dialog then just closes).
 */
export function progressChanges(
  lead: Pick<AdmissionLeadDetail, 'stage' | 'lostReason' | 'nextFollowUpOn'>,
  form: ProgressForm,
): {
  stage?: AdmissionLeadSettableStage;
  lostReason?: string;
  nextFollowUpOn?: string | null;
} | null {
  const body: {
    stage?: AdmissionLeadSettableStage;
    lostReason?: string;
    nextFollowUpOn?: string | null;
  } = {};
  if (form.stage !== lead.stage) body.stage = form.stage;
  if (form.stage === 'LOST') {
    // A new loss, or the reason reworded: the stage goes with its reason.
    if (body.stage || form.lostReason.trim() !== (lead.lostReason ?? '')) {
      body.stage = 'LOST';
      body.lostReason = form.lostReason;
    }
  } else if (form.nextOn !== (lead.nextFollowUpOn ?? '')) {
    body.nextFollowUpOn = form.nextOn || null;
  }
  return Object.keys(body).length > 0 ? body : null;
}

/** The edit dialog's fields, as text. */
export interface LeadEditForm {
  phone: string;
  childName: string;
  guardianName: string;
  classLevelId: string;
  cycleId: string;
  sourceId: string;
  counselorUserId: string;
  note: string;
}

/** The edit dialog's first values: the lead as read. */
export function leadEditForm(lead: AdmissionLeadDetail): LeadEditForm {
  return {
    phone: lead.phone,
    childName: lead.childName,
    guardianName: lead.guardianName ?? '',
    classLevelId: lead.classLevel.id,
    cycleId: lead.cycle?.id ?? '',
    sourceId: lead.source.id,
    counselorUserId: lead.counselor?.id ?? '',
    note: lead.note ?? '',
  };
}

const OPTIONAL: readonly (keyof LeadEditForm)[] = [
  'guardianName',
  'cycleId',
  'counselorUserId',
  'note',
];

/**
 * The edit's request: only the fields the person changed (empty optional ones as null), so a
 * field someone else changed meanwhile is not written back (review of #163, S2; the server's
 * STALE check is the other half). Null when nothing changed.
 */
export function leadEdits(
  lead: AdmissionLeadDetail,
  form: LeadEditForm,
): Partial<Record<keyof LeadEditForm, string | null>> | null {
  const before = leadEditForm(lead);
  const out: Partial<Record<keyof LeadEditForm, string | null>> = {};
  for (const key of Object.keys(before) as (keyof LeadEditForm)[]) {
    if (form[key] === before[key]) continue;
    out[key] = OPTIONAL.includes(key) ? form[key] || null : form[key];
  }
  return Object.keys(out).length > 0 ? out : null;
}
