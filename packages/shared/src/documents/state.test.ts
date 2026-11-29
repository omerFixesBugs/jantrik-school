import { describe, expect, it } from 'vitest';
import { DOCUMENT_STUDENT_STATUSES, documentState, publicDocumentStatus } from './state.js';

// Sprint 1 P9a (decision P9-I): validity is computed. A live ID card is VALID only while its
// student is ACTIVE; a live TC only while the student has left; a deactivated student's documents
// are not valid; a revoked one is REVOKED. The database's document_validity() holds the same rule
// (packages/db/test/document-verify.test.ts checks they agree).
describe('documentState', () => {
  const left = DOCUMENT_STUDENT_STATUSES.filter((s) => s !== 'ACTIVE');

  it('a revoked document is REVOKED, whatever the student', () => {
    for (const kind of ['ID_CARD', 'TC', 'TESTIMONIAL', 'MARKSHEET'] as const) {
      for (const status of DOCUMENT_STUDENT_STATUSES) {
        for (const deactivated of [false, true]) {
          expect(documentState(kind, { revoked: true, status, deactivated })).toEqual({
            state: 'REVOKED',
            why: null,
          });
        }
      }
    }
  });

  it('a deactivated student: NOT_VALID (deactivated), for every kind', () => {
    for (const kind of ['ID_CARD', 'TC', 'TESTIMONIAL', 'MARKSHEET'] as const) {
      expect(documentState(kind, { revoked: false, status: 'ACTIVE', deactivated: true })).toEqual({
        state: 'NOT_VALID',
        why: 'DEACTIVATED',
      });
    }
  });

  it('an ID card: VALID while ACTIVE, NOT_VALID (left) once the student left', () => {
    expect(
      documentState('ID_CARD', { revoked: false, status: 'ACTIVE', deactivated: false }),
    ).toEqual({ state: 'VALID', why: null });
    for (const status of left) {
      expect(documentState('ID_CARD', { revoked: false, status, deactivated: false })).toEqual({
        state: 'NOT_VALID',
        why: 'LEFT',
      });
    }
  });

  it('a TC: VALID once the student left, NOT_VALID (returned) while ACTIVE', () => {
    for (const status of left) {
      expect(documentState('TC', { revoked: false, status, deactivated: false })).toEqual({
        state: 'VALID',
        why: null,
      });
    }
    expect(documentState('TC', { revoked: false, status: 'ACTIVE', deactivated: false })).toEqual({
      state: 'NOT_VALID',
      why: 'RETURNED',
    });
  });

  it('testimonials and marksheets: VALID whatever the status', () => {
    for (const kind of ['TESTIMONIAL', 'MARKSHEET'] as const) {
      for (const status of DOCUMENT_STUDENT_STATUSES) {
        expect(documentState(kind, { revoked: false, status, deactivated: false })).toEqual({
          state: 'VALID',
          why: null,
        });
      }
    }
  });

  it('publicly: VALID or REVOKED, nothing more (S32)', () => {
    expect(publicDocumentStatus({ state: 'VALID', why: null })).toBe('VALID');
    expect(publicDocumentStatus({ state: 'REVOKED', why: null })).toBe('REVOKED');
    expect(publicDocumentStatus({ state: 'NOT_VALID', why: 'LEFT' })).toBe('REVOKED');
  });
});
