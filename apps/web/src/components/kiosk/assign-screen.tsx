'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatIdentifier,
  type AddCardResult,
  type CardAssignList,
  type CardAssignPerson,
  type KioskView,
  type PersonCardView,
  type StaffRole,
} from '@jantrik/shared';
import {
  CircleAlertIcon,
  CircleCheckIcon,
  SkipForwardIcon,
  Undo2Icon,
  UsersIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import {
  CardNo,
  holderName,
  useCardsError,
  useInvalidateCards,
} from '@/components/devices/cards-kit';
import { ReaderTest } from '@/components/devices/cards-reader';
import { SelectField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { KioskEmpty, KioskLoadError } from './kiosk-kit';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { cardKeys } from '@/lib/devices/cards';
import { deviceKeys } from '@/lib/devices/keys';
import { useLabel } from '@/lib/hooks';
import { assignKey, nextWithoutCard, undoGone, withCard } from '@/lib/kiosk/assign';
import { cn } from '@/lib/utils';

/*
 * Tap to assign (phase 2 item 9b-2, P2-9.17; docs/devices.md → Card kiosk): choose a section (roll
 * order) or the staff, then tap each person's card on the reader in turn. Each card goes through
 * the cards API (POST /attendance/cards): a card someone holds names them and is never moved.
 * Undo ends the last card given as a MISTAKE. OWNER and ADMIN only.
 */

const STAFF = 'staff';

/** What the last card did, for the line under the box. */
type Said = { ok: true; text: string } | { ok: false; text: string };

/** A card given here, so the last can be undone. */
interface Given {
  key: string;
  who: string;
  name: string;
  card: PersonCardView;
}

const personPath = (p: CardAssignPerson) =>
  p.person.kind === 'STUDENT' ? { studentId: p.person.id } : { staffUserId: p.person.id };

export function AssignScreen({ deviceId }: { deviceId: string }) {
  const t = useTranslations('devices.kiosk.assign');
  const tRoles = useTranslations('roles');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const queryClient = useQueryClient();
  const invalidate = useInvalidateCards();
  const cardsError = useCardsError();
  const inputRef = useRef<HTMLInputElement>(null);

  const [who, setWho] = useState('');
  /** Who is chosen in which list; until someone is, the list's first without an active card. */
  const [picked, setPicked] = useState<{ who: string; key: string | null } | null>(null);
  const [typed, setTyped] = useState('');
  const [said, setSaid] = useState<Said | null>(null);
  const [given, setGiven] = useState<Given[]>([]);

  const kiosks = useQuery({
    queryKey: deviceKeys.kiosks(tenantId),
    queryFn: () => client.api<KioskView[]>('/attendance/kiosks'),
  });
  const kiosk = kiosks.data?.find((k) => k.id.toLowerCase() === deviceId.toLowerCase());
  const sections = useQuery({
    queryKey: cardKeys.assign(tenantId, ''),
    queryFn: () => client.api<CardAssignList>('/attendance/cards/assign-list'),
  });
  const listKey = cardKeys.assign(tenantId, who);
  const list = useQuery({
    queryKey: listKey,
    queryFn: () =>
      client.api<CardAssignList>(
        `/attendance/cards/assign-list?${who === STAFF ? 'staff=true' : `sectionId=${who}`}`,
      ),
    enabled: who !== '',
  });
  const people = list.data?.people ?? null;
  const format = list.data?.cardFormat ?? sections.data?.cardFormat ?? null;

  const current = picked?.who === who ? picked.key : people ? nextWithoutCard(people, null) : null;
  const setCurrent = (key: string | null) => setPicked({ who, key });

  const person = people?.find((p) => assignKey(p) === current) ?? null;
  const name = (p: CardAssignPerson) => holderName(p.person, locale);

  const focusInput = () => inputRef.current?.focus({ preventScroll: true });
  const setPeople = (
    key: readonly unknown[],
    fn: (people: CardAssignPerson[]) => CardAssignPerson[],
  ) =>
    queryClient.setQueryData<CardAssignList>(key, (old) =>
      old ? { ...old, people: fn(old.people) } : old,
    );

  const add = useMutation({
    mutationFn: ({ p, cardNo }: { p: CardAssignPerson; cardNo: string }) =>
      client.api<AddCardResult>('/attendance/cards', {
        method: 'POST',
        json: { ...personPath(p), cardNo },
      }),
    onSuccess: (res, { p }) => {
      const key = assignKey(p);
      const number = formatIdentifier(res.card.cardNo);
      setSaid({
        ok: true,
        text: res.deviceIdGiven
          ? t('assignedWithId', { number, name: name(p), id: formatIdentifier(res.deviceUserId) })
          : t('assigned', { number, name: name(p) }),
      });
      setGiven((g) => [...g, { key, who, name: name(p), card: res.card }]);
      setPeople(listKey, (list) => withCard(list, key, res.card));
      const next = queryClient.getQueryData<CardAssignList>(listKey)?.people ?? [];
      setCurrent(nextWithoutCard(next, key));
      setTyped('');
      invalidate();
      focusInput();
    },
    onError: (e, { p }) => {
      setSaid({ ok: false, text: cardsError(e, { format: format ?? undefined, self: p.person }) });
      setTyped('');
      focusInput();
    },
  });

  const undo = useMutation({
    mutationFn: (g: Given) =>
      client.api<PersonCardView>(`/attendance/cards/${g.card.id}/end`, {
        method: 'POST',
        json: { reason: 'MISTAKE', updatedAt: g.card.updatedAt },
      }),
    onSuccess: (_card, g) => {
      setGiven((list) => list.slice(0, -1));
      setSaid({
        ok: true,
        text: t('undone', { number: formatIdentifier(g.card.cardNo), name: g.name }),
      });
      setPeople(cardKeys.assign(tenantId, g.who), (list) => withCard(list, g.key, g.card, true));
      if (g.who === who) setCurrent(g.key);
      invalidate();
      focusInput();
    },
    onError: (e, g) => {
      if (undoGone(e)) {
        // Changed or ended elsewhere: it leaves the undo list (Undo moves to the one before).
        setGiven((list) => list.filter((x) => x !== g));
        setSaid({
          ok: false,
          text: t('undoGone', { number: formatIdentifier(g.card.cardNo), name: g.name }),
        });
      } else {
        setSaid({ ok: false, text: cardsError(e) });
      }
      invalidate();
    },
  });

  const submit = () => {
    const cardNo = typed.trim();
    if (!person || cardNo === '' || add.isPending) return;
    add.mutate({ p: person, cardNo });
  };

  const sectionOptions = (sections.data?.sections ?? []).map((s) => ({
    value: s.id,
    label: `${locale === 'bn' ? s.classLevel.nameBn : s.classLevel.nameEn} · ${s.name}`,
  }));
  const last = given.at(-1) ?? null;
  const rollWord = label('roll', t('colRoll'));

  return (
    <div className="flex flex-col gap-5" data-testid="kiosk-assign-page">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold sm:text-2xl">
          {t('title', { name: kiosk?.name ?? '…' })}
        </h2>
        <p className="text-muted-foreground max-w-3xl">{t('subtitle')}</p>
      </div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
        <section
          data-slot="card"
          className="bg-card rounded-card shadow-card flex min-w-0 flex-col gap-4 border p-(--panel-p)"
          aria-labelledby="assign-prompt"
        >
          {sections.isError ? (
            <KioskLoadError error={sections.error} onRetry={() => void sections.refetch()} />
          ) : (
            <SelectField
              id="assign-who"
              label={t('who')}
              value={who}
              onChange={(v) => {
                setWho(v);
                setSaid(null);
              }}
              placeholder={t('whoPlaceholder')}
              options={[...sectionOptions, { value: STAFF, label: t('staff') }]}
              disabled={sections.isPending}
              className="max-w-md"
            />
          )}
          {who !== '' && list.isPending && <Skeleton className="h-24 w-full" />}
          {who !== '' && list.isError && (
            <KioskLoadError error={list.error} onRetry={() => void list.refetch()} />
          )}
          {people && people.length > 0 && (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <p
                id="assign-prompt"
                className="text-2xl font-semibold"
                data-testid="assign-prompt"
                aria-live="polite"
              >
                {person
                  ? person.roll !== null
                    ? t('tapPromptRoll', {
                        name: name(person),
                        roll: formatIdentifier(person.roll),
                      })
                    : t('tapPrompt', { name: name(person) })
                  : t('allDone')}
              </p>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="assign-card" className="text-sm font-medium">
                  {t('input')}
                </label>
                <div className="flex flex-wrap gap-2">
                  <Input
                    id="assign-card"
                    ref={inputRef}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    disabled={!person || !format}
                    autoComplete="off"
                    spellCheck={false}
                    dir="ltr"
                    className="max-w-xs font-mono"
                    aria-describedby="assign-card-hint"
                    data-testid="assign-card"
                    autoFocus
                  />
                  <Button type="submit" disabled={!person || typed.trim() === '' || add.isPending}>
                    {t('assignButton')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!person}
                    onClick={() => {
                      if (!people || !current) return;
                      setSaid(null);
                      setTyped('');
                      setCurrent(nextWithoutCard(people, current));
                      focusInput();
                    }}
                    data-testid="assign-skip"
                  >
                    <SkipForwardIcon aria-hidden className="rtl:rotate-180" />
                    {t('skip')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!last || undo.isPending}
                    onClick={() => last && undo.mutate(last)}
                    data-testid="assign-undo"
                  >
                    <Undo2Icon aria-hidden />
                    {t('undo')}
                  </Button>
                </div>
                <p id="assign-card-hint" className="text-muted-foreground text-sm">
                  {t('inputHint')}
                </p>
              </div>
              {said && (
                <Alert variant={said.ok ? 'default' : 'destructive'} data-testid="assign-said">
                  {said.ok ? <CircleCheckIcon aria-hidden /> : <CircleAlertIcon aria-hidden />}
                  <AlertDescription>{said.text}</AlertDescription>
                </Alert>
              )}
            </form>
          )}
          {people && people.length === 0 && (
            <KioskEmpty icon={UsersIcon} title={t('empty')} testId="assign-empty" />
          )}
        </section>
        <ReaderTest format={format} />
      </div>
      {people && people.length > 0 && (
        <div
          data-slot="card"
          className="bg-card rounded-card shadow-card overflow-x-auto border"
          data-testid="assign-list"
        >
          <table className="w-full text-sm">
            <thead className="text-muted-foreground border-b text-start">
              <tr>
                {who !== STAFF && <th className="px-4 py-2 text-start font-medium">{rollWord}</th>}
                <th className="px-4 py-2 text-start font-medium">{t('colName')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('colCards')}</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {people.map((p) => {
                const key = assignKey(p);
                const now = key === current;
                return (
                  <tr
                    key={key}
                    aria-current={now ? 'true' : undefined}
                    className={cn('border-b last:border-b-0', now && 'bg-primary-soft')}
                    data-testid="assign-row"
                  >
                    {who !== STAFF && (
                      <td className="px-4 py-2 tabular-nums" dir="ltr">
                        {p.roll !== null ? formatIdentifier(p.roll) : '—'}
                      </td>
                    )}
                    <td className="px-4 py-2">
                      <span className="font-medium">{name(p)}</span>
                      {p.roles.length > 0 && (
                        <span className="text-muted-foreground">
                          {' · '}
                          {p.roles.map((r: StaffRole) => tRoles(r)).join(', ')}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {p.cards.length === 0 ? (
                        <span className="text-muted-foreground">{t('noCard')}</span>
                      ) : (
                        <span className="flex flex-wrap gap-x-3">
                          {p.cards.map((c) => (
                            <CardNo key={c.id} value={c.cardNo} />
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-end">
                      {now ? (
                        <span className="text-primary-ink font-medium">{t('now')}</span>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('choose', { name: name(p) })}
                          onClick={() => {
                            setCurrent(key);
                            setSaid(null);
                            focusInput();
                          }}
                        >
                          {t('pick')}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
