'use client';

import { useQuery } from '@tanstack/react-query';
import type { MeContext, Onboarding, SetupChecklistStep } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel } from '@/lib/hooks';
import { useSetupChecklistData } from '@/lib/setup-checklist-data';

/** GET /onboarding: the new owner's setup wizard (OWNER/ADMIN). */
export function useOnboarding(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['onboarding', session?.tenant?.id],
    queryFn: () => client.api<Onboarding>('/onboarding'),
    enabled: enabled && Boolean(session?.tenant),
  });
}

/** Where "Continue setup" goes: the wizard at its next open step. */
export const wizardHref = (w: { nextStep: string | null }): string =>
  w.nextStep ? `/setup/welcome?step=${w.nextStep}` : '/setup/welcome';

/** Where each step is done. */
export const CHECKLIST_HREF: Record<SetupChecklistStep, string> = {
  profile: '/setup/profile',
  year: '/setup',
  classes: '/setup/classes',
  subjects: '/setup/subjects',
  staff: '/staff',
  students: '/students',
  attendance: '/attendance',
  sms: '/attendance/settings#settings-sms',
  fees: '/fees/setup',
  exams: '/exams',
};

export interface ChecklistStep {
  key: SetupChecklistStep;
  done: boolean;
  title: string;
  text: string;
  href: string;
}

/**
 * The dashboard's "Getting started" list for owners and admins: the server's steps (worked out
 * from what the institute has) with their words and where each is done, plus the setup wizard
 * while it is open. One request (it was five).
 */
export function useSetupChecklist(context: MeContext, enabled = true) {
  const t = useTranslations('dashboard');
  const label = useLabel();
  const q = useSetupChecklistData(enabled);

  const student = label('student', 'Student', { inText: true });
  const classLevel = label('class_level', 'Class', { inText: true });
  const section = label('section', 'Section', { inText: true });
  const subject = label('subject', t('subject'), { inText: true });
  const words: Record<SetupChecklistStep, { title: string; text: string }> = {
    profile: { title: t('stepProfile'), text: t('stepProfileText') },
    year: {
      title: t('stepYear', { label: label('academic_year', 'Academic Year', { inText: true }) }),
      text: t('stepYearText'),
    },
    classes: {
      title: t('stepSections', { classLevel, section }),
      text: t('stepSectionsText', { classLevel, section }),
    },
    subjects: {
      title: t('stepSubjects', { subject }),
      text: t('stepSubjectsText', { classLevel }),
    },
    staff: { title: t('stepStaff'), text: t('stepStaffText') },
    students: { title: t('stepStudents', { student }), text: t('stepStudentsText') },
    attendance: { title: t('stepAttendance'), text: t('stepAttendanceText') },
    sms: { title: t('stepSms'), text: t('stepSmsText') },
    fees: { title: t('stepFees'), text: t('stepFeesText') },
    exams: { title: t('stepExams'), text: t('stepExamsText') },
  };
  const data = q.data;
  const steps: ChecklistStep[] = (data?.steps ?? []).map((s) => ({
    ...s,
    ...words[s.key],
    href: CHECKLIST_HREF[s.key],
  }));
  const attendance = context.modules.includes('ATTENDANCE');
  return {
    steps,
    done: data?.done ?? 0,
    total: data?.total ?? 0,
    /** An owner hid it from the dashboard. */
    hidden: data?.hidden ?? false,
    /** The unfinished setup wizard, if this institute has one. */
    wizard: data?.wizard ?? null,
    /** Absent SMS on or off; undefined until the checklist has loaded (or if it failed). */
    absentSms: attendance ? data?.steps.find((s) => s.key === 'sms')?.done : undefined,
    loading: q.isPending,
  };
}
