import type { ModuleKey } from '@jantrik/db';

/**
 * The module every documents route belongs to: DOCUMENTS since self-serve step 2a (SS-2a.1; under
 * CORE before, decision S3). Not the print photos (POST /documents/photos, CORE: exams' printed
 * papers use it too), not the public verification (/v/<code>, no login), and not issuing an exam's
 * marksheets or reading their designs (EXAMS only: the owner's decision of 28 Dec 2026, MK-1).
 */
export const DOCUMENTS_MODULE: ModuleKey = 'DOCUMENTS';
