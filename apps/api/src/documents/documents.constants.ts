import type { ModuleKey } from '@jantrik/db';

/**
 * The module every documents route belongs to: DOCUMENTS since self-serve step 2a (SS-2a.1; under
 * CORE before, decision S3). Not the print photos (POST /documents/photos, CORE: exams' printed
 * papers use it too) and not the public verification (/v/<code>, no login).
 */
export const DOCUMENTS_MODULE: ModuleKey = 'DOCUMENTS';
