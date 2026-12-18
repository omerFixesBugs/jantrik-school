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
