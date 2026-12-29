import type { TrialStatus } from '@jantrik/shared';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TrialBanner } from './trial-banner';

// The trial banner (phase 2 item 1, P2-1.3; self-serve step 4b, SS-4b.5): a self-serve
// institute's is its owners' alone and asks them to choose their plan, on /plan until step 5 builds
// /billing; a platform-made institute's shows to owners and admins as before. GET /plan/trial is a
// stand-in here. Messages: each call's namespace, key and values, as text.

const status = vi.hoisted(() => ({ data: undefined as TrialStatus | undefined }));

vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: status.data }) }));
vi.mock('@/lib/auth/auth-provider', () => ({
  useAuth: () => ({ client: {}, session: { tenant: { id: 'an-institute' } } }),
}));
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}(${Object.entries(values ?? {})
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(',')})`,
  useLocale: () => 'en',
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) =>
    createElement('a', { href }, children),
}));

const trial = (selfServe: boolean, daysLeft: number): TrialStatus => ({
  selfServe,
  trial: { endsOn: '2027-01-10', daysLeft },
});
const render = (owner: boolean, link?: boolean) =>
  renderToStaticMarkup(createElement(TrialBanner, { owner, ...(link === false ? { link } : {}) }));
/** The banner's link: its href and its text. */
const linkOf = (html: string) => {
  const m = /<a href="([^"]*)">(.*?)<\/a>/.exec(html);
  return m ? { href: m[1], text: m[2]!.replace(/<[^>]*>/g, '') } : null;
};

describe('the trial banner', () => {
  beforeEach(() => {
    status.data = undefined;
  });

  it('a self-serve trial’s: for an owner only, “Choose your plan” to /plan', () => {
    status.data = trial(true, 5);
    const html = render(true);
    expect(html).toContain('data-testid="trial-banner"');
    expect(html).toContain('plan.trial.daysLeft(days=5,n=5)');
    expect(linkOf(html)).toEqual({ href: '/plan', text: 'plan.trial.choosePlan()' });
    expect(html).not.toContain('plan.trial.seePlan');
    // Staff (an admin) see none.
    expect(render(false)).toBe('');
    // On /plan itself, no link.
    expect(linkOf(render(true, false))).toBeNull();
  });

  it('a self-serve trial’s last day, and after it: read-only today, for an owner only', () => {
    status.data = trial(true, 0);
    expect(render(true)).toContain('plan.trial.lastDay()');
    expect(render(false)).toBe('');
    status.data = trial(true, -1);
    expect(render(true)).toContain('plan.trial.endedTextSelfServe()');
    expect(render(true)).not.toContain('plan.trial.endedText()');
    expect(render(false)).toBe('');
  });

  it('a platform-made institute’s is unchanged: owners and admins alike, “Plan and modules” to /plan', () => {
    status.data = trial(false, 5);
    const html = render(true);
    expect(html).toContain('plan.trial.daysLeft(days=5,n=5)');
    expect(linkOf(html)).toEqual({ href: '/plan', text: 'plan.trial.seePlan()' });
    expect(html).not.toContain('choosePlan');
    expect(render(false)).toBe(html);
    status.data = trial(false, -1);
    expect(render(false)).toContain('plan.trial.endedText()');
    expect(render(false)).not.toContain('endedTextSelfServe');
  });

  it('nothing without a trial end', () => {
    for (const selfServe of [true, false]) {
      status.data = { selfServe, trial: null };
      expect(render(true)).toBe('');
      expect(render(false)).toBe('');
    }
  });
});
