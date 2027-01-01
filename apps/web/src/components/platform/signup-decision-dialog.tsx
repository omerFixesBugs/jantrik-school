'use client';

import type { PlatformSignupDecision, PlatformSignupRequest } from '@jantrik/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Field, TextField } from '@/components/form-kit';
import { usePlatformError } from '@/components/platform/institute-kit';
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
import { platformApi } from '@/lib/platform/platform-api';
import {
  approveSlugInput,
  signupDecisionError,
  signupReasonInput,
  signupRequestName,
  type SignupDecisionAction,
} from '@/lib/platform/signup-requests';

// Deciding one sign-up request (self-serve step 6c, SS-6c.4, SS-6c.6, SS-6c.7): a file of its own
// so the requests page and the institute page load it only when an admin opens one (next/dynamic).

const textareaClass =
  'min-h-20 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive dark:bg-input/30';

/**
 * Approve: the institute is made from the request as it is (its modules, its students, its type);
 * the admin may only pick another link name when its own is taken. Reject, or grant another trial:
 * a reason kept for Jantrik (never sent to the person). Either way the lists are read again.
 */
export function SignupDecisionDialog({
  request,
  action,
  onClose,
}: {
  request: PlatformSignupRequest;
  action: SignupDecisionAction;
  onClose: () => void;
}) {
  const t = useTranslations('platformSignups');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  const [slug, setSlug] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (body: { slug?: string } | { reason: string }) =>
      platformApi<PlatformSignupDecision>(`/platform/signup-requests/${request.id}/${action}`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: () => {
      toast.success(t(`done_${action}`));
      onClose();
    },
    onError: (e) => {
      const known = signupDecisionError(e);
      setRefused(known ? t(`decisionError_${known}`) : explain(e));
    },
    onSettled: () => {
      for (const key of ['platform-signup-requests', 'platform-institutes', 'platform-institute']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  const Icon = action === 'approve' ? CheckIcon : action === 'reject' ? XIcon : RotateCcwIcon;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="signup-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t(`title_${action}`)}</DialogTitle>
          <DialogDescription>
            {t('dialogRequest', { name: signupRequestName(request, locale), slug: request.slug })}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setRefused(null);
            if (action === 'approve') {
              const out = approveSlugInput(slug);
              setProblem('problem' in out ? t('slugProblem') : null);
              if (!('problem' in out)) decide.mutate(out);
            } else {
              const out = signupReasonInput(reason);
              setProblem('problem' in out ? t(`reasonProblem_${out.problem}`) : null);
              if (!('problem' in out)) decide.mutate(out);
            }
          }}
        >
          {action === 'approve' ? (
            <>
              <p className="text-muted-foreground text-sm">{t('approveHint')}</p>
              {request.slugFree === false && (
                <Alert data-testid="signup-slug-taken">
                  <AlertDescription>
                    {t('approveSlugTaken', { slug: request.slug })}
                  </AlertDescription>
                </Alert>
              )}
              <TextField
                id="signup-approve-slug"
                label={t('approveSlug')}
                hint={t('approveSlugHint', { slug: request.slug })}
                value={slug}
                onChange={setSlug}
                dir="ltr"
                autoComplete="off"
                error={problem}
                data-testid="signup-approve-slug"
              />
            </>
          ) : (
            <Field
              id="signup-reason"
              label={t('reason')}
              hint={t(`reasonHint_${action}`)}
              error={problem}
              required
            >
              <textarea
                id="signup-reason"
                className={textareaClass}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? 'signup-reason-error' : 'signup-reason-hint'}
                data-testid="signup-reason"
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
              variant={action === 'reject' ? 'destructive' : 'default'}
              disabled={decide.isPending}
              data-testid="signup-decide"
            >
              <Icon aria-hidden />
              {t(`action_${action}`)}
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
