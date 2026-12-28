import type { GuardianChild, MeContext } from '@jantrik/shared';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ChildCards } from './child-cards';

// A guardian's child card shows a module's line only while the institute has the module. The API
// refuses the line's data too, and the transport line renders nothing without data, so a broken
// gate would not show on the page: this renders the card itself. Each line is a marker here
// (`data-line`), and the lazy ones load through a stand-in for next/dynamic.

const lines = vi.hoisted(() => ({
  marker: (react: typeof import('react'), name: string) => () =>
    react.createElement('i', { 'data-line': name }),
}));

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'bn',
}));
vi.mock('next/dynamic', () => ({
  default: (load: () => Promise<ComponentType<object>>) => {
    let loaded: ComponentType<object> | null = null;
    void load().then((c) => {
      loaded = c;
    });
    return (props: object) => (loaded ? createElement(loaded, props) : null);
  },
}));
vi.mock('@/lib/hooks', () => ({ useLabel: () => (_key: string, fallback: string) => fallback }));
vi.mock('@/components/student-photo', async () => ({
  StudentAvatar: lines.marker(await import('react'), 'avatar'),
}));
vi.mock('@/components/attendance/child-calendar', async () => ({
  ChildCalendar: lines.marker(await import('react'), 'attendance'),
}));
vi.mock('@/components/documents/child-documents-line', async () => ({
  ChildDocumentsLine: lines.marker(await import('react'), 'documents'),
}));
vi.mock('@/components/exams/child-results-summary', async () => ({
  ChildResultsSummary: lines.marker(await import('react'), 'exams'),
}));
vi.mock('@/components/fees/guardian/child-fees-summary', async () => ({
  ChildFeesSummary: lines.marker(await import('react'), 'fees'),
}));
vi.mock('@/components/hifz/guardian', async () => ({
  ChildHifzLine: lines.marker(await import('react'), 'hifz'),
}));
vi.mock('@/components/lesson-eval/child-line', async () => ({
  ChildLessonEvalLine: lines.marker(await import('react'), 'lessonEval'),
}));
vi.mock('@/components/routine/child-line', async () => ({
  ChildRoutineLine: lines.marker(await import('react'), 'routine'),
}));
vi.mock('@/components/diary/child-line', async () => ({
  ChildDiaryLine: lines.marker(await import('react'), 'diary'),
}));
vi.mock('@/components/transport/child-line', async () => ({
  ChildTransportLine: lines.marker(await import('react'), 'transport'),
}));

const child = {
  id: '01a28c50-4f2c-738b-8c47-dd3aa070b18a',
  studentCode: 'SHP-2026-0002',
  nameBn: 'রাফি',
  nameEn: 'Rafi',
  photoId: null,
  enrolment: null,
} as unknown as GuardianChild;

const card = (modules: string[]) =>
  renderToStaticMarkup(
    createElement(ChildCards, {
      items: [child],
      modules: ['CORE', ...modules] as MeContext['modules'],
    }),
  );

describe('a guardian’s child card', () => {
  beforeAll(async () => {
    // The lazy lines (routine, diary, transport) are loaded before the card is drawn.
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('shows the transport line only while the institute has TRANSPORT (P2-MK.5)', () => {
    const off = card(['ATTENDANCE', 'FEES']);
    // The lazy lines did load: the routine line (CORE) is there.
    expect(off).toContain('data-line="routine"');
    expect(off).not.toContain('data-line="transport"');
    expect(card(['ATTENDANCE', 'FEES', 'TRANSPORT'])).toContain('data-line="transport"');
  });

  it('shows the documents line only while the institute has DOCUMENTS (SS-2a.1)', () => {
    expect(card(['FEES'])).not.toContain('data-line="documents"');
    expect(card(['FEES', 'DOCUMENTS'])).toContain('data-line="documents"');
  });
});
