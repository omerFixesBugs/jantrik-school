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
