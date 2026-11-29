'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  canTransferFrom,
  formatDate,
  formatTaka,
  type DonationFundsResponse,
  type FundStatement,
  type FundStatementEntry,
} from '@jantrik/shared';
import { ArrowLeftRightIcon, DownloadIcon, HandCoinsIcon, HandHeartIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  DonationsTabs,
  RestrictedBadge,
  donationKeys,
  downloadCsv,
  useDonationError,
  useDonationRoles,
  useFundName,
} from '@/components/donations/kit';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { ReasonDialog } from '@/components/fees/counter/reason-dialog';
import { TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';

export default function FundStatementPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <StatementScreen />
      </div>
    </PageGate>
  );
}

/**
 * A fund's statement for a period (this month by default): the opening balance, every entry
 * (voided ones struck through and not counted), the closing balance; CSV. OWNER/ADMIN may void a
 * payment out or a transfer here (a donation is voided on its receipt).
 */
function StatementScreen() {
  const t = useTranslations('donations.statement');
  const tCommon = useTranslations('donations.common');
  const tOverview = useTranslations('donations.overview');
  const locale = useLocale() as Locale;
  const name = useFundName();
  const describe = useDonationError();
  const queryClient = useQueryClient();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const { manages } = useDonationRoles();
  const { id } = useParams<{ id: string }>();
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const today = funds.data?.today ?? '';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const start = from || (today ? `${today.slice(0, 7)}-01` : '');
  const end = to || today;
  const statement = useQuery({
    queryKey: donationKeys.statement(tenantId, id, start, end),
    queryFn: () =>
      client.api<FundStatement>(`/donations/funds/${id}/statement?from=${start}&to=${end}`),
    enabled: !!start && !!end && start <= end,
  });
  const [voiding, setVoiding] = useState<FundStatementEntry | null>(null);
  const [downloading, setDownloading] = useState(false);

  if (funds.isPending || (statement.isPending && statement.fetchStatus !== 'idle')) {
    return <Skeleton className="h-96 w-full" aria-busy="true" />;
  }
  const failed = funds.error ?? statement.error;
  if (failed) {
    const gone = failed instanceof ApiError && failed.status === 404;
    return (
      <LoadError
        message={gone ? tCommon('notFound') : `${tCommon('loadFailed')} ${describe(failed)}`}
        onRetry={gone ? undefined : () => void statement.refetch()}
      />
    );
  }
  const fund = funds.data?.funds.find((f) => f.id === id);
  const st = statement.data;
  if (!fund || !st) return null;

  const csv = async () => {
    setDownloading(true);
    try {
      await downloadCsv(
        client,
        `/donations/funds/${id}/statement/csv?from=${start}&to=${end}&locale=${locale}`,
        `fund-${fund.receiptPrefix}-${start}-${end}.csv`,
      );
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="fund-statement">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold break-words">{t('title', { fund: name(fund) })}</h2>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{tCommon('balance')}</span>
            <span className="font-semibold tabular-nums" data-testid="statement-balance">
              {formatTaka(fund.balancePaisa, locale)}
            </span>
            {fund.restricted && <RestrictedBadge />}
          </p>
          {fund.restricted && (
            <p className="text-muted-foreground max-w-prose text-sm">{tCommon('restrictedHint')}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          {fund.isActive && (
            <ButtonLink href={`/donations/receive?fund=${fund.id}`} variant="outline" size="sm">
              <HandHeartIcon aria-hidden />
              {tOverview('receive')}
            </ButtonLink>
          )}
          {manages && fund.isActive && (
            <ButtonLink href={`/donations/disburse?fund=${fund.id}`} variant="outline" size="sm">
              <HandCoinsIcon aria-hidden />
              {tOverview('disburse')}
            </ButtonLink>
          )}
          {manages && canTransferFrom(fund) && (
            <ButtonLink href={`/donations/transfer?from=${fund.id}`} variant="outline" size="sm">
              <ArrowLeftRightIcon aria-hidden />
              {tOverview('transfer')}
            </ButtonLink>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void csv()}
            disabled={downloading}
            data-testid="statement-csv"
          >
            <DownloadIcon aria-hidden />
            {tCommon('csv')}
          </Button>
        </div>
      </div>

      <div className="grid max-w-md grid-cols-2 gap-(--gap) print:hidden">
        <TextField
          id="statement-from"
          label={t('from')}
          type="date"
          value={start}
          onChange={setFrom}
          max={end}
        />
        <TextField
          id="statement-to"
          label={t('to')}
          type="date"
          value={end}
          onChange={setTo}
          min={start}
          max={today}
        />
      </div>

      <dl className="grid grid-cols-2 gap-(--gap) sm:grid-cols-4" data-testid="statement-totals">
        {(
          [
            ['opening', st.openingPaisa],
            ['in', st.inPaisa],
            ['out', st.outPaisa],
            ['closing', st.closingPaisa],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="bg-card rounded-card border p-3">
            <dt className="text-muted-foreground text-sm">{t(key)}</dt>
            <dd className="text-lg font-semibold tabular-nums" data-testid={`statement-${key}`}>
              {formatTaka(value, locale)}
            </dd>
          </div>
        ))}
      </dl>

      {st.entries.length === 0 ? (
        <p className="text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="bg-card rounded-card divide-y border" data-testid="statement-entries">
          {st.entries.map((e) => {
            const isVoid = e.status === 'VOID';
            const voidable = manages && !isVoid && !e.reversal && e.kind !== 'DONATION';
            return (
              <li
                key={`${e.kind}-${e.id}-${e.reversal ? 'void' : 'entry'}`}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
                data-testid="statement-entry"
                data-kind={e.reversal ? 'VOID' : e.kind}
                data-status={e.status}
              >
                <div className="flex min-w-0 flex-col">
                  <span className="text-sm">
                    {formatDate(e.date, locale)} ·{' '}
                    {e.reversal ? t('voidOf', { kind: t(`kind.${e.kind}`) }) : t(`kind.${e.kind}`)}
                  </span>
                  {e.kind === 'DONATION' ? (
                    <Link
                      href={`/donations/receipts/${e.id}`}
                      className="text-link font-mono text-sm"
                    >
                      {e.label}
                    </Link>
                  ) : (
                    <span className="break-words">{e.label}</span>
                  )}
                  <span className="text-muted-foreground text-sm">
                    {e.party ?? (e.kind === 'DONATION' ? tCommon('anonymous') : '')}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {isVoid && !e.reversal && <StatusPill kind="void">{tCommon('void')}</StatusPill>}
                  <span
                    className={`font-semibold tabular-nums ${e.signedPaisa < 0 ? 'text-destructive' : ''}`}
                  >
                    {e.signedPaisa < 0 ? '−' : '+'}
                    {formatTaka(e.amountPaisa, locale)}
                  </span>
                  {voidable && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setVoiding(e)}
                      data-testid="statement-void"
                    >
                      {t('void')}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {voiding && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setVoiding(null)}
          title={t('voidTitle')}
          description={t('voidText', {
            amount: formatTaka(voiding.amountPaisa, locale),
            date: formatDate(voiding.date, locale),
          })}
          confirmLabel={t('voidConfirm')}
          errorText={describe}
          onConfirm={async (reason) => {
            const path =
              voiding.kind === 'DISBURSEMENT'
                ? `/donations/disbursements/${voiding.id}/void`
                : `/donations/transfers/${voiding.id}/void`;
            try {
              await client.api(path, { method: 'POST', json: { reason } });
              toast.success(t('voided'));
              setVoiding(null);
            } finally {
              void queryClient.invalidateQueries({ queryKey: ['donations'] });
            }
          }}
        />
      )}
    </div>
  );
}
