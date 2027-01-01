import { SIGNUP_TERMS_VERSION, type PlatformSignupRequest } from '@jantrik/shared';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignupDecisionDialog } from './signup-decision-dialog';

// Deciding a sign-up request (self-serve step 6c, review round 1): the decide button is off while
// a decision is on its way (one approval, one SMS: a second click sends nothing), and the reason's
// box is described by its hint. Messages: each call's key, as text. The mutation is a stand-in.

const decide = vi.hoisted(() => ({ isPending: false, mutate: () => undefined }));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
  useLocale: () => 'en',
}));
vi.mock('sonner', () => ({ toast: { success: () => undefined, error: () => undefined } }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: () => decide,
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));
vi.mock('@/components/platform/institute-kit', () => ({
  usePlatformError: () => (e: unknown) => String(e),
}));
vi.mock('@/lib/platform/platform-api', () => ({ platformApi: () => Promise.resolve({}) }));
vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    disabled,
    ...rest
  }: {
    children?: ReactNode;
    disabled?: boolean;
    'data-testid'?: string;
  }) => createElement('button', { disabled, 'data-testid': rest['data-testid'] }, children),
}));
vi.mock('@/components/ui/dialog', () => {
  const pass = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  return {
    Dialog: pass,
    DialogContent: pass,
    DialogHeader: pass,
    DialogTitle: pass,
    DialogDescription: pass,
  };
});

const request: PlatformSignupRequest = {
  id: 'r-1',
  state: 'PENDING_APPROVAL',
  queuedReason: 'APPROVAL_MODE',
  createdAt: '2027-01-01T04:00:00.000Z',
  updatedAt: '2027-01-01T04:00:00.000Z',
  completedAt: null,
  decidedAt: null,
  decidedBy: null,
  rejectReason: null,
  trialReleasedAt: null,
  trialReleasedBy: null,
  trialReleaseReason: null,
  institute: null,
  instituteNameBn: 'আলোর পথ স্কুল',
  instituteNameEn: 'Alor Poth School',
  type: { key: 'NCTB_SCHOOL_BN', nameBn: 'স্কুল', nameEn: 'School' },
  slug: 'alor-poth',
  modules: ['CORE', 'FEES'],
  studentCount: 120,
  termsVersion: SIGNUP_TERMS_VERSION,
  phoneMasked: '+88017XXXXX678',
  locale: 'bn',
  attempts: 0,
  lastError: null,
  forgotten: false,
  slugFree: true,
};

const render = (action: 'approve' | 'reject' | 'release') =>
  renderToStaticMarkup(
    createElement(SignupDecisionDialog, { request, action, onClose: () => undefined }),
  );
const decideButton = (html: string) => {
  const tag = /<button[^>]*data-testid="signup-decide"[^>]*>/.exec(html);
  expect(tag).not.toBeNull();
  return tag![0];
};

describe('the sign-up decision dialog', () => {
  beforeEach(() => {
    decide.isPending = false;
  });

  it('the decide button is off while a decision is on its way (no second click)', () => {
    for (const action of ['approve', 'reject', 'release'] as const) {
      decide.isPending = false;
      expect(decideButton(render(action)), action).not.toMatch(/\sdisabled=""/);
      decide.isPending = true;
      expect(decideButton(render(action)), action).toMatch(/\sdisabled=""/);
    }
  });

  it('the reason’s box is described by its hint', () => {
    const html = render('reject');
    const box = /<textarea[^>]*data-testid="signup-reason"[^>]*>/.exec(html)?.[0];
    expect(box).toMatch(/aria-describedby="signup-reason-hint"/);
    expect(html).toMatch(/<p id="signup-reason-hint"/);
  });
});
