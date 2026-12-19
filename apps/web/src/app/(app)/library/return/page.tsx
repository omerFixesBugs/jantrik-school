'use client';

import { useMutation } from '@tanstack/react-query';
import { LIBRARY_LIMITS, formatCount, type LibraryLoanResult } from '@jantrik/shared';
import { CheckCircle2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, ToggleField } from '@/components/form-kit';
import {
  AccessionForm,
  BackLink,
  LibraryNotice,
  MemberLink,
  StatePill,
  useLibraryAccess,
  useLibraryError,
  useLibraryRefresh,
} from '@/components/library/kit';
import { TextArea } from '@/components/library/title-fields';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

/**
 * Return (P2-4.8): scan or type the copy's number, Enter takes it back at once (its open loan
 * closed). "Damaged" keeps the copy off the shelf with the note. Late returns say how late. Each
 * scan goes with the damaged switch and note as they were when it was scanned; the next scan need
 * not wait for the one before.
 */
export default function ReturnPage() {
  return (
    <PageGate page="library">
      <ReturnGate />
    </PageGate>
  );
}

function ReturnGate() {
  const t = useTranslations('library.desk');
  const access = useLibraryAccess();
  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.circulate) return <LibraryNotice>{t('keepersOnly')}</LibraryNotice>;
  return <Return />;
}

function Return() {
  const t = useTranslations('library.desk');
  const tc = useTranslations('library.common');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const [damaged, setDamaged] = useState(false);
  const [note, setNote] = useState('');
  const [done, setDone] = useState<LibraryLoanResult[]>([]);

  const back = useMutation({
    mutationFn: (v: { accessionNo: string; damaged: boolean; note: string | null }) =>
      client.api<LibraryLoanResult>('/library/loans/return', { method: 'POST', json: v }),
    onSuccess: (r) => {
      refresh();
      setDone((old) => [r, ...old]);
      toast.success(t('returned', { title: r.loan.title.title }));
    },
    onError: (e, v) => {
      // Not taken back: its damaged switch and note come back, unless the next scan has its own.
      if (v.damaged) {
        setDamaged(true);
        setNote((now) => now || (v.note ?? ''));
      }
      toast.error(describe(e));
    },
  });

  function takeBack(accessionNo: string) {
    back.mutate({ accessionNo, damaged, note: damaged ? note.trim() || null : null });
    setDamaged(false);
    setNote('');
  }

  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/library" label={tc('back')} />
      <SectionCard id="return-book" title={t('returnTitle')} hint={t('returnHint')}>
        <AccessionForm
          id="return-accession"
          label={t('accession')}
          submitLabel={t('takeBackNow')}
          onNumber={takeBack}
          pending={back.isPending}
        >
          <ToggleField
            id="return-damaged"
            checked={damaged}
            onChange={setDamaged}
            label={t('damaged')}
            hint={t('damagedHint')}
          />
          {damaged && (
            <TextArea
              id="return-note"
              label={t('note')}
              value={note}
              onChange={setNote}
              maxLength={LIBRARY_LIMITS.closeNote}
              rows={2}
            />
          )}
        </AccessionForm>
      </SectionCard>

      {done.length > 0 && (
        <SectionCard id="return-done" title={t('returnedNow')}>
          <ul className="flex flex-col divide-y" data-testid="return-done-list">
            {done.map((r) => (
              <li key={r.loan.id} className="flex items-start gap-2 py-2">
                <CheckCircle2Icon aria-hidden className="text-success mt-0.5 size-4 shrink-0" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="break-words">
                    {r.loan.title.title} ·{' '}
                    <span className="font-mono">{r.loan.copy.accessionNo}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    <MemberLink member={r.loan.member} />
                    <StatePill state={r.copyState} />
                    {r.loan.daysOverdue > 0 && (
                      <span className="text-destructive font-medium" data-testid="returned-late">
                        {t('returnedLate', { days: formatCount(r.loan.daysOverdue, locale) })}
                      </span>
                    )}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}
    </div>
  );
}
