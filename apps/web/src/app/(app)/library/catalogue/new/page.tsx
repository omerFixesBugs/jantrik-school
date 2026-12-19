'use client';

import { useMutation } from '@tanstack/react-query';
import {
  LIBRARY_LIMITS,
  formatCount,
  toAsciiDigits,
  type LibraryTitleDetail,
} from '@jantrik/shared';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, TextField } from '@/components/form-kit';
import { ActionBar } from '@/components/form-layout';
import { SegmentedControl } from '@/components/kit/segmented-control';
import {
  LibraryNotice,
  useLibraryAccess,
  useLibraryError,
  useLibraryRefresh,
} from '@/components/library/kit';
import { TextArea, TitleFields } from '@/components/library/title-fields';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import {
  EMPTY_TITLE_FORM,
  parseAccessionList,
  titleBody,
  titleProblems,
  type TitleForm,
} from '@/lib/library';

/**
 * A new title (OWNER/ADMIN, P2-4.3, P2-4.11) and its first copies: N numbered by the counter, or
 * the numbers already on the books' labels typed or scanned in.
 */
export default function NewTitlePage() {
  return (
    <PageGate page="library">
      <NewTitle />
    </PageGate>
  );
}

function NewTitle() {
  const t = useTranslations('library.title');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const access = useLibraryAccess();
  const [v, setV] = useState<TitleForm>(EMPTY_TITLE_FORM);
  const [mode, setMode] = useState<'auto' | 'typed'>('auto');
  const [count, setCount] = useState('1');
  const [typed, setTyped] = useState('');
  const [touched, setTouched] = useState(false);
  const set = (key: keyof TitleForm) => (value: string) =>
    setV((old) => ({ ...old, [key]: value }));

  const create = useMutation({
    mutationFn: (copies: { copies: number } | { accessionNos: string[] }) =>
      client.api<LibraryTitleDetail>('/library/titles', {
        method: 'POST',
        json: { ...titleBody(v), ...copies },
      }),
    onSuccess: (title) => {
      refresh();
      toast.success(t('created'));
      router.push(`/library/catalogue/${idPart(title.id)}`);
    },
    onError: (e) => toast.error(describe(e)),
  });

  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.manage) return <LibraryNotice>{t('adminOnly')}</LibraryNotice>;

  const problems = titleProblems(v);
  const n = count.trim() ? Number(toAsciiDigits(count.trim())) : 0;
  const countOk = Number.isInteger(n) && n >= 0 && n <= LIBRARY_LIMITS.copiesAtOnce;
  const list = parseAccessionList(typed);
  const typedProblem =
    list.bad.length > 0
      ? t('badNumbers', { list: list.bad.join(', ') })
      : list.repeated.length > 0
        ? t('repeatedNumbers', { list: list.repeated.join(', ') })
        : list.tooLong.length > 0
          ? t('longNumbers', {
              list: list.tooLong.join(', '),
              max: formatCount(LIBRARY_LIMITS.typedAccessionNo, locale),
            })
          : list.numbers.length > LIBRARY_LIMITS.copiesAtOnce
            ? t('tooMany', { max: formatCount(LIBRARY_LIMITS.copiesAtOnce, locale) })
            : null;
  const copiesProblem =
    mode === 'auto'
      ? countOk
        ? null
        : t('countRange', { max: formatCount(LIBRARY_LIMITS.copiesAtOnce, locale) })
      : typedProblem;
  const shown = touched ? problems : {};

  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (Object.keys(problems).length > 0 || copiesProblem) return;
        create.mutate(mode === 'auto' ? { copies: n } : { accessionNos: list.numbers });
      }}
    >
      <SectionCard id="title-details" title={t('newTitle')} hint={t('newHint')}>
        <TitleFields v={v} set={set} problems={shown} autoFocus />
      </SectionCard>
      <SectionCard id="title-copies" title={t('copiesTitle')} hint={t('copiesHint')}>
        <SegmentedControl
          value={mode}
          onChange={setMode}
          label={t('copiesTitle')}
          options={[
            { value: 'auto', label: t('auto') },
            { value: 'typed', label: t('typed') },
          ]}
          testId="copies-mode"
        />
        {mode === 'auto' ? (
          <TextField
            id="title-copies-count"
            label={t('count')}
            hint={t('countHint')}
            value={count}
            onChange={setCount}
            inputMode="numeric"
            error={touched ? copiesProblem : null}
            className="max-w-48"
          />
        ) : (
          <TextArea
            id="title-copies-typed"
            label={t('typedNumbers')}
            hint={t('typedHint')}
            value={typed}
            onChange={setTyped}
            maxLength={LIBRARY_LIMITS.copiesAtOnce * (LIBRARY_LIMITS.accessionNo + 2)}
            error={touched ? copiesProblem : null}
            rows={4}
            mono
          />
        )}
      </SectionCard>
      <ActionBar>
        <ButtonLink variant="outline" href="/library/catalogue">
          {t('cancel')}
        </ButtonLink>
        <Button type="submit" disabled={create.isPending} data-testid="save-title">
          {t('save')}
        </Button>
      </ActionBar>
    </form>
  );
}
