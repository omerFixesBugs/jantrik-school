'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  CARD_END_REASONS,
  CARD_NOTE_MAX,
  formatCount,
  formatDate,
  formatIdentifier,
  type AddCardResult,
  type CardEndReason,
  type PersonCards,
  type PersonCardView,
} from '@jantrik/shared';
import { IdCardIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, Field, SectionCard, TextField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import {
  cardKeys,
  panelState,
  personQuery,
  previewCardNo,
  type CardPerson,
} from '@/lib/devices/cards';
import { idPart } from '@/lib/documents/ids';
import { CardNo, holderName, useCardsError, useFormatWords, useInvalidateCards } from './cards-kit';

/*
 * The Cards panel (phase 2 item 9b-1, docs/devices.md → Cards): a person's active cards, adding
 * one by typing or by a tap on a USB reader (it types the number and presses Enter), ending one
 * with a reason, and the ended ones. Owners and admins only; the student's page and the staff
 * list load it on demand.
 */

/** On a student's page. */
export function PersonCardsPanel({ studentId }: { studentId: string }) {
  const t = useTranslations('devices.cards.panel');
  return (
    <SectionCard id="profile-cards" title={t('title')} hint={t('hint')}>
      <CardsBody person={{ studentId }} id="student-cards" />
    </SectionCard>
  );
}

/** From a staff member's card on the staff list (staff have no page of their own). */
export function StaffCardsDialog({
  userId,
  name,
  onClose,
}: {
  userId: string;
  name: string;
  onClose: () => void;
}) {
  const t = useTranslations('devices.cards.panel');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="staff-cards"
      >
        <DialogHeader>
          <DialogTitle>{t('titleFor', { name })}</DialogTitle>
          <DialogDescription>{t('hint')}</DialogDescription>
        </DialogHeader>
        <CardsBody person={{ staffUserId: userId }} id="staff-cards" />
      </DialogContent>
    </Dialog>
  );
}

function CardsBody({ person, id }: { person: CardPerson; id: string }) {
  const t = useTranslations('devices.cards');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const [ending, setEnding] = useState<PersonCardView | null>(null);
  const q = useQuery({
    queryKey: cardKeys.person(session?.tenant?.id, person),
    queryFn: () => client.api<PersonCards>(`/attendance/cards/person?${personQuery(person)}`),
    enabled: !!session?.tenant?.id,
  });

  if (q.isPending) return <Skeleton className="h-28" />;
  if (q.isError)
    return (
      <div className="flex flex-wrap items-center gap-3" data-testid="cards-load-failed">
        <p className="text-destructive text-sm" role="alert">
          {t('panel.loadFailed')}
        </p>
        <Button variant="outline" size="sm" onClick={() => void q.refetch()}>
          {t('panel.retry')}
        </Button>
      </div>
    );

  const data = q.data;
  const state = panelState(data);
  return (
    <div className="flex flex-col gap-4" data-testid="cards-panel">
      {data.active.length === 0 ? (
        <p className="text-muted-foreground text-sm" data-testid="cards-none">
          {t('panel.none')}
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {data.active.map((c) => (
            <li
              key={c.id}
              className="flex items-center gap-3 px-3 py-2.5"
              data-testid="card-active"
              data-card={c.cardNo}
            >
              <IdCardIcon aria-hidden className="text-muted-foreground size-5 shrink-0" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <CardNo value={c.cardNo} className="font-semibold" />
                {c.note && <span className="text-sm break-words">{c.note}</span>}
                <span className="text-muted-foreground text-sm">
                  {t('panel.since', { date: formatDate(c.createdAt, locale) })}
                  {c.createdBy && ` · ${t('panel.by', { name: holderName(c.createdBy, locale) })}`}
                </span>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEnding(c)}
                aria-label={t('panel.endLabel', { number: formatIdentifier(c.cardNo) })}
                data-testid="card-end"
              >
                {t('panel.end')}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {state.add ? (
        <AddCardForm data={data} person={person} id={id} />
      ) : (
        <p className="text-muted-foreground text-sm" data-testid="cards-cannot-add">
          {state.why === 'LIMIT'
            ? t('panel.limit', { count: formatCount(data.active.length, locale) })
            : state.why === 'DELETED'
              ? t('panel.notHolderStudent')
              : state.why === 'NOT_IN_ROSTER'
                ? t('panel.notInRoster')
                : t('panel.notHolderStaff')}
        </p>
      )}

      {data.deviceUserId ? (
        <p className="text-muted-foreground text-sm" data-testid="cards-device-id">
          {t('panel.deviceId', { id: data.deviceUserId })}
        </p>
      ) : (
        state.add && <p className="text-muted-foreground text-sm">{t('panel.noDeviceId')}</p>
      )}

      {data.ended.length > 0 && (
        <details className="text-sm" data-testid="cards-ended">
          <summary className="text-muted-foreground min-h-11 cursor-pointer content-center">
            {t('panel.ended', { count: formatCount(data.ended.length, locale) })}
          </summary>
          <ul className="flex flex-col gap-1">
            {data.ended.map((c) => (
              <li key={c.id} data-testid="card-ended" data-card={c.cardNo}>
                <CardNo value={c.cardNo} />
                <span className="text-muted-foreground">
                  {' · '}
                  {t('panel.endedLine', {
                    reason: c.endReason ? t(`reason.${c.endReason}`) : '',
                    date: c.endedAt ? formatDate(c.endedAt, locale) : '',
                  })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {ending && <EndCardDialog card={ending} onClose={() => setEnding(null)} />}
    </div>
  );
}

/**
 * Add a card: type the number, or click the field and tap the card on a reader plugged into this
 * computer (it types the number and presses Enter, which sends the form). The number as it will be
 * saved shows while typing; the server checks it again with the institute's format.
 */
function AddCardForm({ data, person, id }: { data: PersonCards; person: CardPerson; id: string }) {
  const t = useTranslations('devices.cards.panel');
  const message = useCardsError();
  const formatWords = useFormatWords();
  const invalidate = useInvalidateCards();
  const { client } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<{ text: string; code?: string } | null>(null);
  const preview = previewCardNo(raw, data.cardFormat);

  const add = useMutation({
    mutationFn: (cardNo: string) =>
      client.api<AddCardResult>('/attendance/cards', {
        method: 'POST',
        json: { ...person, cardNo, ...(note.trim() ? { note: note.trim() } : {}) },
      }),
    onSuccess: (r) => {
      setRaw('');
      setNote('');
      setError(null);
      invalidate();
      const number = formatIdentifier(r.card.cardNo);
      toast.success(
        r.deviceIdGiven ? t('addedWithId', { number, id: r.deviceUserId }) : t('added', { number }),
      );
      input.current?.focus();
    },
    onError: (e) => {
      setError({
        text: message(e, { format: data.cardFormat, self: data.person }),
        code: e instanceof ApiError ? e.code : undefined,
      });
      // Someone else changed this person's cards meanwhile: show them as they are now.
      if (e instanceof ApiError && e.status === 409) invalidate();
      input.current?.focus();
    },
  });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // A reader types fast: read the field itself, not the last render's copy.
    const value = input.current?.value ?? raw;
    const check = previewCardNo(value, data.cardFormat);
    if (check.kind === 'EMPTY' || add.isPending) return;
    if (check.kind === 'BAD') {
      setError({ text: t('notNumber', { format: formatWords(data.cardFormat) }) });
      return;
    }
    add.mutate(value);
  };

  const live =
    preview.kind === 'OK' && preview.changed
      ? t('willSave', { number: formatIdentifier(preview.cardNo) })
      : preview.kind === 'BAD'
        ? t('notNumber', { format: formatWords(data.cardFormat) })
        : null;
  const cardId = `${id}-number`;
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" data-testid="card-add">
      <Field id={cardId} label={t('addLabel')} error={error?.text} hint={t('addHint')}>
        <Input
          ref={input}
          id={cardId}
          name="cardNo"
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value);
            if (error) setError(null);
          }}
          placeholder={t('addPlaceholder')}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          inputMode={data.cardFormat === 'DECIMAL' ? 'numeric' : 'text'}
          maxLength={100}
          dir="ltr"
          className="font-mono"
          aria-invalid={error ? true : undefined}
          aria-describedby={`${error ? `${cardId}-error` : `${cardId}-hint`} ${cardId}-live`}
          data-testid="card-input"
        />
        <p
          id={`${cardId}-live`}
          aria-live="polite"
          className={
            preview.kind === 'BAD' ? 'text-warning text-sm' : 'text-muted-foreground text-sm'
          }
          data-testid="card-preview"
        >
          {live}
        </p>
      </Field>
      {error?.code === 'DEVICE_ID_NEEDED' && (
        <Link
          href="/attendance/devices/people"
          className="text-link -mt-1 w-fit text-sm hover:underline"
          data-testid="cards-people-link"
        >
          {t('peopleLink')}
        </Link>
      )}
      <TextField
        id={`${id}-note`}
        label={t('note')}
        value={note}
        onChange={setNote}
        placeholder={t('notePlaceholder')}
        maxLength={CARD_NOTE_MAX}
        autoComplete="off"
      />
      <Button
        type="submit"
        className="self-start"
        disabled={add.isPending}
        data-testid="card-add-submit"
      >
        <PlusIcon aria-hidden />
        {t('add')}
      </Button>
    </form>
  );
}

/** End a card: why (lost, replaced, …), then it stops counting at once. Its record stays. */
export function EndCardDialog({ card, onClose }: { card: PersonCardView; onClose: () => void }) {
  const t = useTranslations('devices.cards');
  const message = useCardsError();
  const invalidate = useInvalidateCards();
  const { client } = useAuth();
  const [reason, setReason] = useState<CardEndReason | null>(null);
  const number = formatIdentifier(card.cardNo);
  const end = useMutation({
    mutationFn: (why: CardEndReason) =>
      client.api<PersonCardView>(`/attendance/cards/${idPart(card.id)}/end`, {
        method: 'POST',
        json: { reason: why, updatedAt: card.updatedAt },
      }),
    onSuccess: () => {
      invalidate();
      onClose();
      toast.success(t('endDialog.done', { number }));
    },
    onError: (e) => {
      toast.error(message(e));
      // STALE or CARD_ENDED (or the card is gone): the list as it is now, and the dialog closes.
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        invalidate();
        onClose();
      }
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="card-end-dialog">
        <DialogHeader>
          <DialogTitle>{t('endDialog.title', { number })}</DialogTitle>
          <DialogDescription>{t('endDialog.description')}</DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{t('endDialog.reason')}</legend>
          <div className="flex flex-wrap gap-2">
            {CARD_END_REASONS.map((r) => (
              <ChoiceChip
                key={r}
                type="radio"
                name="card-end-reason"
                checked={reason === r}
                onChange={() => setReason(r)}
              >
                {t(`reason.${r}`)}
              </ChoiceChip>
            ))}
          </div>
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('endDialog.cancel')}
          </Button>
          <Button
            variant="destructive"
            disabled={!reason || end.isPending}
            onClick={() => reason && end.mutate(reason)}
            data-testid="card-end-confirm"
          >
            {t('endDialog.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
