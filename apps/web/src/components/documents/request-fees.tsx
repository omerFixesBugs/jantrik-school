'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DOCUMENT_REQUEST_KINDS,
  formatTaka,
  type DocumentRequestFeesView,
  type DocumentRequestKind,
  type DocumentRequestView,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField } from '@/components/form-kit';
import { MoneyField } from '@/components/fees/money-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useDocumentError } from '@/lib/documents/api';
import { displayName } from '@/lib/names';

// The fee of a request (workload item 2, DR-B; docs/documents.md → Requests, docs/fees.md →
// One-off charges): charged once when the office approves, cancelled when it refuses.

/** One line on what the request costs: what approving charges, what is owed, or paid. */
export function RequestFeeLine({
  request: r,
  audience,
}: {
  request: DocumentRequestView;
  audience: 'guardian' | 'office';
}) {
  const t = useTranslations('documents.requests.fee');
  const locale = useLocale() as Locale;
  const taka = (p: number) => formatTaka(p, locale);
  let text: string | null = null;
  let tone = 'text-muted-foreground';
  if (r.fee?.cancelled) text = t('cancelled', { amount: taka(r.fee.amountPaisa) });
  else if (r.fee && r.fee.owedPaisa > 0) {
    text = t(`owed.${audience}`, { amount: taka(r.fee.amountPaisa), owed: taka(r.fee.owedPaisa) });
    tone = 'text-warning font-medium';
  } else if (r.fee) {
    text = t('paid', { amount: taka(r.fee.amountPaisa) });
    tone = 'text-success';
  } else if (r.feeOnApproval !== null && r.status === 'REQUESTED') {
    text = t('onApproval', { amount: taka(r.feeOnApproval) });
  }
  return (
    <>
      {text && (
        <p className={`text-sm ${tone}`} data-testid="request-fee">
          {text}
        </p>
      )}
      {r.feeOverrideReason && (
        <p className="text-muted-foreground text-sm">
          {t('override')} {r.feeOverrideReason}
        </p>
      )}
    </>
  );
}

type FeeRow = { kind: DocumentRequestKind; feeHeadId: string; amountPaisa: number | null };

/** The office sets each kind's fee and the OTHER head it is charged under; blank is free. */
export function RequestFeesCard() {
  const t = useTranslations('documents.requests.fees');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const explain = useDocumentError();
  const query = useQuery({
    queryKey: ['documents', tenantId, 'requests', 'fees'],
    queryFn: () => client.api<DocumentRequestFeesView>('/documents/requests/fees'),
    enabled: !!tenantId,
  });
  if (query.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{explain(query.error)}</AlertDescription>
      </Alert>
    );
  }
  if (!query.data) return <Skeleton className="rounded-card h-40" />;
  // Without the fees module a request is free, and there is nothing to set.
  if (!query.data.feesOn) return null;
  return (
    <SectionCard id="request-fees" title={t('title')} hint={t('hint')}>
      {query.data.heads.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noHeads')}</p>
      ) : (
        <FeesForm
          key={JSON.stringify(query.data.fees)}
          view={query.data}
          onSaved={() => void query.refetch()}
          save={(fees) =>
            client.api('/documents/requests/fees', {
              method: 'PUT',
              body: JSON.stringify({ fees }),
            })
          }
        />
      )}
    </SectionCard>
  );
}

function FeesForm({
  view,
  save,
  onSaved,
}: {
  view: DocumentRequestFeesView;
  save: (
    fees: { kind: DocumentRequestKind; feeHeadId: string; amountPaisa: number }[],
  ) => Promise<unknown>;
  onSaved: () => void;
}) {
  const t = useTranslations('documents.requests');
  const locale = useLocale() as Locale;
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<FeeRow[]>(() =>
    DOCUMENT_REQUEST_KINDS.map((kind) => {
      const fee = view.fees.find((f) => f.kind === kind);
      return {
        kind,
        feeHeadId: fee?.feeHeadId ?? view.heads[0]!.id,
        amountPaisa: fee?.amountPaisa ?? null,
      };
    }),
  );
  const mutation = useMutation({
    mutationFn: () =>
      save(
        rows.flatMap((r) =>
          r.amountPaisa && r.amountPaisa > 0
            ? [{ kind: r.kind, feeHeadId: r.feeHeadId, amountPaisa: r.amountPaisa }]
            : [],
        ),
      ),
    onSuccess: () => {
      toast.success(t('fees.saved'));
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
      onSaved();
    },
    onError: (e) => toast.error(explain(e)),
  });
  const set = (kind: DocumentRequestKind, patch: Partial<FeeRow>) =>
    setRows((all) => all.map((r) => (r.kind === kind ? { ...r, ...patch } : r)));
  const heads = view.heads.map((h) => ({
    value: h.id,
    label: displayName(h.nameBn, h.nameEn, locale),
  }));
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.mutate();
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={onSubmit}>
      {rows.map((r) => (
        <fieldset key={r.kind} className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">{t(`kind.${r.kind}`)}</legend>
          <MoneyField
            id={`fee-${r.kind}`}
            label={t('fees.amount')}
            hint={t('fees.amountHint')}
            valuePaisa={r.amountPaisa}
            onChange={(amountPaisa) => set(r.kind, { amountPaisa })}
            testId={`fee-${r.kind}`}
          />
          <SelectField
            id={`fee-head-${r.kind}`}
            label={t('fees.head')}
            value={r.feeHeadId}
            onChange={(feeHeadId) => set(r.kind, { feeHeadId })}
            options={heads}
          />
        </fieldset>
      ))}
      <Button type="submit" className="min-h-11 self-start" disabled={mutation.isPending}>
        {t('fees.save')}
      </Button>
    </form>
  );
}
