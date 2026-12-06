'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDate, formatTaka, type VoucherView } from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  AccountsTabs,
  PrintTitle,
  SignatureLines,
  accountKeys,
  useAccountLabel,
  useAccountsError,
  useAccountsRoles,
  useName,
} from '@/components/accounts/kit';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { ReasonDialog } from '@/components/fees/counter/reason-dialog';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

export default function VoucherPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <VoucherScreen />
      </div>
    </PageGate>
  );
}

/**
 * One voucher: its lines, who entered it, its void (if any); printable on A4 with signature
 * lines. OWNER/ADMIN void a manual voucher with a reason; a posted one is reversed by its source.
 */
function VoucherScreen() {
  const t = useTranslations('accounts.voucherView');
  const tVoucher = useTranslations('accounts.voucher');
  const tCommon = useTranslations('accounts.common');
  const tTypes = useTranslations('accounts.types');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = useAccountsError();
  const { manages } = useAccountsRoles();
  const label = useAccountLabel();
  const name = useName();
  const { id } = useParams<{ id: string }>();
  const voucher = useQuery({
    queryKey: accountKeys.voucher(session?.tenant?.id, id),
    queryFn: () => client.api<VoucherView>(`/accounts/vouchers/${id}`),
  });
  const [voiding, setVoiding] = useState(false);

  if (voucher.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (voucher.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(voucher.error)}`}
        onRetry={() => void voucher.refetch()}
      />
    );
  }
  const v = voucher.data;
  const isVoid = v.status === 'VOID';
  const person = (p: { name: string; nameBn: string | null }) =>
    locale === 'bn' ? (p.nameBn ?? p.name) : p.name;

  return (
    <div
      className="print-area flex flex-col gap-(--section-gap)"
      data-testid="voucher-view"
      data-status={v.status}
    >
      <PrintTitle title={`${tTypes(v.type)} ${t('voucher')}`} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="font-mono text-xl font-semibold" data-testid="voucher-number">
            {v.number}
          </h2>
          <p className="text-muted-foreground text-sm">
            {tTypes(v.type)} · {formatDate(v.date, locale, 'long')}
            {v.purpose !== 'ORDINARY' ? ` · ${t(`purpose.${v.purpose}`)}` : ''}
          </p>
          <p className="break-words">{v.narration}</p>
          {isVoid && v.void && (
            <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="voucher-void">
              <StatusPill kind="void">{tCommon('void')}</StatusPill>
              {t('voidedBy', {
                name: person(v.void.by),
                date: formatDate(v.void.at.slice(0, 10), locale),
                reason: v.void.reason,
              })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <Button
            variant="outline"
            size="sm"
            onClick={() => window.print()}
            data-testid="voucher-print"
          >
            <PrinterIcon aria-hidden />
            {tCommon('print')}
          </Button>
          {manages && !isVoid && !v.posted && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setVoiding(true)}
              data-testid="voucher-void-open"
            >
              {t('void')}
            </Button>
          )}
        </div>
      </div>

      <div className="bg-card rounded-card overflow-x-auto border print:border-0">
        <table className="w-full text-sm" data-testid="voucher-lines">
          <thead>
            <tr className="border-b text-start">
              <th className="px-3 py-2 text-start font-medium">{tVoucher('account')}</th>
              <th className="px-3 py-2 text-start font-medium">{tVoucher('fund')}</th>
              <th className="px-3 py-2 text-end font-medium">{tVoucher('debit')}</th>
              <th className="px-3 py-2 text-end font-medium">{tVoucher('credit')}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {v.lines.map((l) => (
              <tr key={l.lineNo} className={isVoid ? 'line-through' : undefined}>
                <td className="px-3 py-2">
                  {label(l.account)}
                  {l.note && <span className="text-muted-foreground block text-xs">{l.note}</span>}
                </td>
                <td className="px-3 py-2">{name(l.fund)}</td>
                <td className="num px-3 py-2 text-end tabular-nums">
                  {l.side === 'DEBIT' ? formatTaka(l.amountPaisa, locale) : ''}
                </td>
                <td className="num px-3 py-2 text-end tabular-nums">
                  {l.side === 'CREDIT' ? formatTaka(l.amountPaisa, locale) : ''}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t font-semibold">
              <td className="px-3 py-2" colSpan={2}>
                {tCommon('total')}
              </td>
              <td className="px-3 py-2 text-end tabular-nums">
                {formatTaka(v.totalPaisa, locale)}
              </td>
              <td className="px-3 py-2 text-end tabular-nums">
                {formatTaka(v.totalPaisa, locale)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-muted-foreground text-sm">
        {v.posted
          ? t('postedNote')
          : v.createdBy
            ? t('enteredBy', {
                name: person(v.createdBy),
                date: formatDate(v.createdAt.slice(0, 10), locale),
              })
            : null}
      </p>
      <SignatureLines roles={[t('signAccountant'), t('signChecked'), t('signApproved')]} />

      {voiding && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setVoiding(false)}
          title={t('voidTitle', { number: v.number })}
          description={t('voidText')}
          confirmLabel={t('voidConfirm')}
          errorText={describe}
          onConfirm={async (reason) => {
            try {
              await client.api(`/accounts/vouchers/${v.id}/void`, {
                method: 'POST',
                json: { reason },
              });
              toast.success(t('voided'));
              setVoiding(false);
            } finally {
              void queryClient.invalidateQueries({ queryKey: ['accounts'] });
            }
          }}
        />
      )}
    </div>
  );
}
