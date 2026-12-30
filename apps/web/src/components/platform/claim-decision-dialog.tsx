'use client';

import {
  formatBdPhone,
  formatTaka,
  type PlatformPaymentClaim,
  type PlatformPaymentClaimDecision,
} from '@jantrik/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckIcon, XIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/form-kit';
import { usePlatformError } from '@/components/platform/institute-kit';
import { MoneyField } from '@/components/platform/taka-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Locale } from '@/i18n/config';
import {
  approveChecks,
  approveInput,
  claimDecisionError,
  initialApproveAmount,
  rejectInput,
} from '@/lib/platform/payment-claims';
import { platformApi } from '@/lib/platform/platform-api';

// Approving or rejecting one bKash claim (self-serve step 5b, SS-5b.8, SS-5b.10): a file of its own
// so "Payments to check" loads it only when an admin opens one (next/dynamic).

const textareaClass =
  'min-h-20 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive dark:bg-input/30';

/**
 * Approve: the amount to record, prefilled with the claim's (at most what is left), as a bKash
 * payment with the TrxID as its reference, paid on the day the owner claimed. Reject: a reason the
 * owner sees. Either way the list, the invoices and the institutes are read again.
 */
export function ClaimDecisionDialog({
  claim,
  action,
  onClose,
}: {
  claim: PlatformPaymentClaim;
  action: 'approve' | 'reject';
  onClose: () => void;
}) {
  const t = useTranslations('platformClaims');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(() => initialApproveAmount(claim));
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (body: { amountPaisa: number } | { reason: string }) =>
      platformApi<PlatformPaymentClaimDecision>(`/platform/payment-claims/${claim.id}/${action}`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: () => {
      toast.success(action === 'approve' ? t('approved') : t('rejected'));
      onClose();
    },
    onError: (e) => {
      const known = claimDecisionError(e);
      setRefused(known ? t(`decisionError_${known}`) : explain(e));
    },
    onSettled: () => {
      for (const key of [
        'platform-payment-claims',
        'platform-invoices',
        'platform-invoice',
        'platform-institutes',
        'platform-institute',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  const left = claim.invoice.totalPaisa - claim.invoice.paidPaisa;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="claim-dialog"
      >
        <DialogHeader>
          <DialogTitle>{action === 'approve' ? t('approveTitle') : t('rejectTitle')}</DialogTitle>
          <DialogDescription>
            {t('dialogClaim', {
              name: claim.tenant.name,
              amount: formatTaka(claim.amountPaisa, locale),
              trx: claim.trxId,
              number: formatBdPhone(claim.senderNumber),
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setRefused(null);
            if (action === 'approve') {
              const out = approveInput(claim, amount);
              setProblem('problem' in out ? t(`approveProblem_${out.problem}`) : null);
              if (!('problem' in out)) decide.mutate(out);
            } else {
              const out = rejectInput(reason);
              setProblem('problem' in out ? t(`rejectProblem_${out.problem}`) : null);
              if (!('problem' in out)) decide.mutate(out);
            }
          }}
        >
          {action === 'approve' ? (
            <>
              <Alert data-testid="claim-approve-check">
                <AlertDescription>
                  {t('approveCheck', approveChecks(claim, locale))}
                </AlertDescription>
              </Alert>
              <p className="text-muted-foreground text-sm">
                {t('approveHint', {
                  reference: claim.invoice.reference,
                  left: formatTaka(left, locale),
                })}
              </p>
              <MoneyField
                id="claim-approve-amount"
                label={t('approveAmount')}
                value={amount}
                onChange={setAmount}
                error={problem}
                testId="claim-approve-amount"
              />
            </>
          ) : (
            <Field
              id="claim-reject-reason"
              label={t('rejectReason')}
              hint={t('rejectReasonHint')}
              error={problem}
              required
            >
              <textarea
                id="claim-reject-reason"
                className={textareaClass}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
                aria-invalid={problem ? true : undefined}
                data-testid="claim-reject-reason"
              />
            </Field>
          )}
          {refused && (
            <Alert variant="destructive">
              <AlertDescription role="alert">{refused}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant={action === 'approve' ? 'default' : 'destructive'}
              disabled={decide.isPending}
              data-testid="claim-decide"
            >
              {action === 'approve' ? <CheckIcon aria-hidden /> : <XIcon aria-hidden />}
              {action === 'approve' ? t('approve') : t('reject')}
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('cancel')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
