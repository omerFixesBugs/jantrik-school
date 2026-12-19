'use client';

import {
  formatCount,
  formatDate,
  formatIdentifier,
  type AssetProblemRow,
  type AssetProblems,
} from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { CloseProblem } from '@/components/assets/close-problem';
import {
  AssetsNotice,
  BackLink,
  useAssetsAccess,
  useAssetsError,
  useAssetsQuery,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { named, personName } from '@/lib/assets';
import { idPart } from '@/lib/documents/ids';

/**
 * Open problems (P2-6.6): every problem reported and not yet closed, the oldest first; OWNER/ADMIN
 * close one with what was done.
 */
export default function AssetProblemsPage() {
  return (
    <PageGate page="assets">
      <Problems />
    </PageGate>
  );
}

function Problems() {
  const t = useTranslations('assets.problems');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const access = useAssetsAccess();
  const q = useAssetsQuery<AssetProblems>('/assets/problems');
  const [closing, setClosing] = useState<AssetProblemRow | null>(null);
  const manage = access.data?.manage ?? false;
  return (
    <div className="flex flex-col gap-4">
      <BackLink href="/assets" label={tc('back')} />
      {q.isError ? (
        <AssetsNotice>{describe(q.error)}</AssetsNotice>
      ) : !q.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : q.data.rows.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {t('none')}
        </p>
      ) : (
        <>
          {q.data.truncated && (
            <AssetsNotice>
              {t('cut', { shown: formatCount(q.data.rows.length, locale) })}
            </AssetsNotice>
          )}
          <ul className="flex flex-col gap-2" data-testid="problem-list">
            {q.data.rows.map((p) => (
              <li
                key={p.id}
                className="bg-card flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 shadow-xs"
                data-testid="problem-row"
                data-tag={p.asset.tagCode}
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <Link
                    href={`/assets/${idPart(p.asset.id)}`}
                    className="flex flex-wrap items-baseline gap-x-2 hover:underline"
                  >
                    <span className="font-mono text-sm font-medium">
                      {formatIdentifier(p.asset.tagCode)}
                    </span>
                    <span className="font-medium break-words">{p.asset.name}</span>
                  </Link>
                  <span className="break-words whitespace-pre-wrap">{p.note}</span>
                  <span className="text-muted-foreground text-sm">
                    {[
                      named(p.asset.location, locale),
                      t('reported', {
                        name: personName(p.by, locale),
                        date: formatDate(p.happenedOn, locale, 'medium'),
                      }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {manage && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setClosing(p)}
                    data-testid="close-problem"
                  >
                    {t('close')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {manage && closing && <CloseProblem problem={closing} onClose={() => setClosing(null)} />}
    </div>
  );
}
