'use client';

import { useMutation } from '@tanstack/react-query';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_LIMITS,
  formatCount,
  type SupportCategory,
  type SupportTicketDetail,
} from '@jantrik/shared';
import { SendIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  MessageBox,
  SupportBackLink,
  SupportNotice,
  useSupportError,
  useSupportRefresh,
} from '@/components/support/kit';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';

/** A new ticket (P2-7b): subject, kind and the first message; then its thread. */
export default function NewSupportTicketPage() {
  return (
    <PageGate page="support">
      <NewTicket />
    </PageGate>
  );
}

const length = (v: string) => [...v.trim()].length;

function NewTicket() {
  const t = useTranslations('support.new');
  const tc = useTranslations('support.common');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const { client } = useAuth();
  const describe = useSupportError();
  const refresh = useSupportRefresh();
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<SupportCategory>('QUESTION');
  const [body, setBody] = useState('');
  const [checked, setChecked] = useState(false);

  const open = useMutation({
    mutationFn: () =>
      client.api<SupportTicketDetail>('/support/tickets', {
        method: 'POST',
        json: { subject: subject.trim(), category, body: body.trim() },
      }),
    onSuccess: (ticket) => {
      refresh();
      toast.success(t('sent'));
      router.replace(`/support/${idPart(ticket.id)}`);
    },
  });

  const subjectError =
    checked && length(subject) < SUPPORT_LIMITS.subjectMin
      ? t('subjectShort', { min: formatCount(SUPPORT_LIMITS.subjectMin, locale) })
      : null;
  const bodyError = checked && length(body) === 0 ? t('bodyEmpty') : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setChecked(true);
    if (length(subject) < SUPPORT_LIMITS.subjectMin || length(body) === 0) return;
    open.mutate();
  };

  return (
    <div className="flex flex-col gap-4">
      <SupportBackLink />
      <SectionCard id="support-new-ticket" title={t('title')} hint={t('hint')}>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <TextField
            id="support-subject"
            label={t('subject')}
            hint={t('subjectHint')}
            value={subject}
            onChange={setSubject}
            maxLength={SUPPORT_LIMITS.subject}
            error={subjectError}
            required
            autoComplete="off"
          />
          <SelectField
            id="support-category"
            label={t('category')}
            value={category}
            onChange={(v) => setCategory(v as SupportCategory)}
            options={SUPPORT_CATEGORIES.map((c) => ({ value: c, label: tc(`category.${c}`) }))}
            className="max-w-sm"
            required
          />
          <MessageBox
            id="support-body"
            label={t('body')}
            hint={t('bodyHint')}
            value={body}
            onChange={setBody}
            maxLength={SUPPORT_LIMITS.body}
            error={bodyError}
            rows={7}
            required
          />
          {open.isError && <SupportNotice>{describe(open.error)}</SupportNotice>}
          <Button
            type="submit"
            className="self-start"
            disabled={open.isPending}
            data-testid="support-send"
          >
            <SendIcon aria-hidden />
            {t('submit')}
          </Button>
        </form>
      </SectionCard>
    </div>
  );
}
