'use client';

import { useMutation } from '@tanstack/react-query';
import {
  WEBSITE_LIMITS,
  WEBSITE_PERSON_GROUPS,
  formatCount,
  isPlainText,
  pickText,
  type BiText,
  type UpdateWebsitePersonBody,
  type WebsiteGalleryView,
  type WebsitePeopleView,
  type WebsitePersonGroup,
  type WebsitePersonView,
  type WebsitePictureView,
  type WebsiteStaffOption,
} from '@jantrik/shared';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  PencilIcon,
  PlusIcon,
  ShieldAlertIcon,
  Trash2Icon,
  UserPlusIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { ConfirmDialog, FormDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Thumb } from '@/components/website/block-editor';
import {
  BackLink,
  BiField,
  useWebsiteError,
  useWebsiteQuery,
  useWebsiteRefresh,
} from '@/components/website/kit';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { pictureNumbers } from '@/lib/website/blocks';
import { newPersonBody, personPatchBody, type PersonForm } from '@/lib/website/people';

/**
 * The website's people (phase 2a, P2-8c.21–24): teachers, officers and staff, and the managing
 * committee, each a name, a designation and perhaps a gallery picture. "Add from staff" copies a
 * staff member's name and payroll designation once, never a phone or a photo (P2-8c.22). The
 * page asks, above everything else, that a person agree before their photo is shown.
 */
export default function WebsitePeoplePage() {
  return (
    <PageGate page="website">
      <People />
    </PageGate>
  );
}

function People() {
  const t = useTranslations('website.people');
  const tc = useTranslations('website.common');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const people = useWebsiteQuery<WebsitePeopleView>('/website/people');
  const gallery = useWebsiteQuery<WebsiteGalleryView>('/website/gallery');
  const [editing, setEditing] = useState<WebsitePersonView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<WebsitePersonView | null>(null);
  const [staffOpen, setStaffOpen] = useState(false);
  const list = people.data?.people ?? [];
  const max = people.data?.max ?? WEBSITE_LIMITS.people;
  const pictures = gallery.data?.pictures ?? [];
  const full = list.length >= max;
  const remove = useMutation({
    mutationFn: (p: WebsitePersonView) =>
      client.api<void>(`/website/people/${idPart(p.id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('deleted'));
      setDeleting(null);
      refresh();
    },
    onError: (e) => toast.error(describe(e)),
  });
  // Up or down within the group: the group is numbered again from 0, and only the people whose
  // place changed are saved (each with its own `updatedAt`, so a change meanwhile is 409 STALE).
  const move = useMutation({
    mutationFn: async ({
      group,
      from,
      to,
    }: {
      group: WebsitePersonView[];
      from: number;
      to: number;
    }) => {
      const order = [...group];
      const [one] = order.splice(from, 1);
      order.splice(to, 0, one!);
      for (const [i, p] of order.entries()) {
        if (p.sortOrder === i) continue;
        const body: UpdateWebsitePersonBody = { sortOrder: i, updatedAt: p.updatedAt };
        await client.api<WebsitePersonView>(`/website/people/${idPart(p.id)}`, {
          method: 'PATCH',
          json: body,
        });
      }
    },
    onSuccess: () => toast.success(t('moved')),
    onError: (e) => toast.error(describe(e)),
    onSettled: () => refresh(),
  });
  const name = (p: WebsitePersonView) => pickText(p.name, locale).text;
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/website" label={tc('back')} />
      <Alert data-testid="website-people-consent">
        <ShieldAlertIcon aria-hidden />
        <AlertTitle>{t('consentTitle')}</AlertTitle>
        <AlertDescription>{t('consent')}</AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => setEditing('new')}
          disabled={!people.data || full}
          data-testid="website-person-new"
        >
          <PlusIcon aria-hidden />
          {t('new')}
        </Button>
        <Button
          variant="outline"
          onClick={() => setStaffOpen(true)}
          disabled={!people.data || full}
          data-testid="website-person-from-staff"
        >
          <UserPlusIcon aria-hidden />
          {t('fromStaff')}
        </Button>
      </div>
      <SectionCard
        id="website-people"
        title={t('count', {
          count: formatCount(list.length, locale),
          max: formatCount(max, locale),
        })}
        hint={t('hint')}
      >
        {people.error ? (
          <p className="text-destructive text-sm" role="alert">
            {describe(people.error)}
          </p>
        ) : !people.data ? (
          <Skeleton className="h-60" />
        ) : (
          <div className="flex flex-col gap-5">
            {WEBSITE_PERSON_GROUPS.map((g) => {
              const group = list.filter((p) => p.group === g);
              return (
                <section key={g} className="flex flex-col gap-2" data-testid={`website-group-${g}`}>
                  <h3 className="font-semibold">{tc(`groups.${g}`)}</h3>
                  {group.length === 0 ? (
                    <p className="text-muted-foreground text-sm">{t('empty')}</p>
                  ) : (
                    <ul className="divide-y">
                      {group.map((p, i) => {
                        const picture = pictures.find((x) => x.id === p.photoItemId) ?? null;
                        const designation = pickText(p.designation, locale).text;
                        return (
                          <li
                            key={p.id}
                            className="flex flex-wrap items-center gap-3 py-2"
                            data-testid="website-person"
                          >
                            {picture ? (
                              <Thumb picture={picture} className="size-12 rounded-full" />
                            ) : (
                              <div aria-hidden className="bg-muted size-12 shrink-0 rounded-full" />
                            )}
                            <div className="flex min-w-0 flex-1 flex-col">
                              <span className="font-medium break-words">{name(p)}</span>
                              {designation && (
                                <span className="text-muted-foreground text-sm break-words">
                                  {designation}
                                </span>
                              )}
                              {p.staffProfileId && (
                                <Pill tone="neutral" className="mt-1 w-fit">
                                  {t('fromStaffPill')}
                                </Pill>
                              )}
                            </div>
                            <div className="flex gap-1">
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={t('moveUp', { name: name(p) })}
                                disabled={i === 0 || move.isPending}
                                onClick={() => move.mutate({ group, from: i, to: i - 1 })}
                              >
                                <ArrowUpIcon aria-hidden />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={t('moveDown', { name: name(p) })}
                                disabled={i === group.length - 1 || move.isPending}
                                onClick={() => move.mutate({ group, from: i, to: i + 1 })}
                              >
                                <ArrowDownIcon aria-hidden />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={`${tc('edit')}: ${name(p)}`}
                                onClick={() => setEditing(p)}
                              >
                                <PencilIcon aria-hidden />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={`${tc('delete')}: ${name(p)}`}
                                onClick={() => setDeleting(p)}
                              >
                                <Trash2Icon aria-hidden />
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </SectionCard>
      {editing && (
        <PersonDialog
          key={editing === 'new' ? 'new' : editing.updatedAt}
          person={editing === 'new' ? null : editing}
          pictures={gallery.data ? gallery.data.pictures : null}
          onClose={() => setEditing(null)}
        />
      )}
      {staffOpen && <StaffDialog onClose={() => setStaffOpen(false)} />}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('deleteTitle')}
        body={t('deleteBody')}
        confirmLabel={tc('delete')}
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
    </div>
  );
}

/** A text fits: within `max` characters, on one line, plain. */
const fits = (v: string, max: number) => [...v.trim()].length <= max && isPlainText(v, false);

function PersonDialog({
  person,
  pictures,
  onClose,
}: {
  person: WebsitePersonView | null;
  /** The gallery's pictures, or null until they load (the photo is then left as it is). */
  pictures: WebsitePictureView[] | null;
  onClose: () => void;
}) {
  const t = useTranslations('website.people');
  const tc = useTranslations('website.common');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const [group, setGroup] = useState<WebsitePersonGroup>(person?.group ?? 'TEACHER');
  const [name, setName] = useState<BiText>(person?.name ?? { bn: '', en: '' });
  const [designation, setDesignation] = useState<BiText>(person?.designation ?? { bn: '', en: '' });
  // undefined until the photo is changed here: only then does a save send it.
  const [photo, setPhoto] = useState<string | undefined>(undefined);
  const [tried, setTried] = useState(false);
  const numbers = pictureNumbers(pictures ?? []);
  const shownPhoto = photo ?? person?.photoItemId ?? '';
  const chosen = pictures?.find((p) => p.id === shownPhoto) ?? null;
  const pictureName = (p: WebsitePictureView) =>
    pickText(p.caption, locale).text.trim() ||
    t('pictureName', { album: pickText(p.album, locale).text, n: numbers.get(p.id) ?? 1 });
  const nameOk =
    name.bn.trim().length > 0 &&
    fits(name.bn, WEBSITE_LIMITS.personName) &&
    fits(name.en, WEBSITE_LIMITS.personName);
  const designationOk =
    fits(designation.bn, WEBSITE_LIMITS.designation) &&
    fits(designation.en, WEBSITE_LIMITS.designation);
  const save = useMutation({
    mutationFn: () => {
      const form: PersonForm = { group, name, designation, photo };
      if (!person) {
        return client.api<WebsitePersonView>('/website/people', {
          method: 'POST',
          json: newPersonBody(form),
        });
      }
      return client.api<WebsitePersonView>(`/website/people/${idPart(person.id)}`, {
        method: 'PATCH',
        json: personPatchBody(person, form),
      });
    },
    onSuccess: () => {
      toast.success(person ? t('saved') : t('created'));
      refresh();
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={person ? t('editTitle') : t('newTitle')}
      submitLabel={person ? tc('save') : t('create')}
      pending={save.isPending}
      noValidate
      testId="website-person-dialog"
      onSubmit={() => {
        setTried(true);
        if (nameOk && designationOk) save.mutate();
      }}
    >
      <SelectField
        id="website-person-group"
        label={t('group')}
        value={group}
        onChange={(v) => setGroup(v as WebsitePersonGroup)}
        options={WEBSITE_PERSON_GROUPS.map((g) => ({ value: g, label: tc(`groups.${g}`) }))}
      />
      <BiField
        id="website-person-name"
        label={t('name')}
        value={name}
        onChange={setName}
        maxLength={WEBSITE_LIMITS.personName}
        error={
          tried && !nameOk
            ? name.bn.trim()
              ? t('textProblem')
              : t('needName', { max: formatCount(WEBSITE_LIMITS.personName, locale) })
            : null
        }
      />
      <BiField
        id="website-person-designation"
        label={t('designation')}
        value={designation}
        onChange={setDesignation}
        maxLength={WEBSITE_LIMITS.designation}
        error={tried && !designationOk ? t('textProblem') : null}
      />
      <p className="text-muted-foreground -mt-2 text-sm">{t('designationHint')}</p>
      {pictures === null ? null : pictures.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noPictures')}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <SelectField
            id="website-person-photo"
            label={t('photo')}
            hint={t('photoHint')}
            value={chosen ? shownPhoto : ''}
            onChange={setPhoto}
            options={[
              { value: '', label: t('noPhoto') },
              ...pictures.map((p) => ({ value: p.id, label: pictureName(p) })),
            ]}
            className="min-w-56 flex-1"
          />
          {chosen && <Thumb picture={chosen} className="size-16 rounded-full" />}
        </div>
      )}
    </FormDialog>
  );
}

/** Active staff members to add: their names and payroll designations only (P2-8c.22). */
function StaffDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('website.people');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const staff = useWebsiteQuery<WebsiteStaffOption[]>('/website/people/staff');
  const add = useMutation({
    mutationFn: (s: WebsiteStaffOption) =>
      client.api<WebsitePersonView>(`/website/people/from-staff/${idPart(s.staffProfileId)}`, {
        method: 'POST',
      }),
    onSuccess: () => {
      toast.success(t('addDone'));
      refresh();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="website-staff-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('staffTitle')}</DialogTitle>
          <DialogDescription>{t('staffHint')}</DialogDescription>
        </DialogHeader>
        {staff.error ? (
          <p className="text-destructive text-sm" role="alert">
            {describe(staff.error)}
          </p>
        ) : !staff.data ? (
          <Skeleton className="h-40" />
        ) : staff.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('staffEmpty')}</p>
        ) : (
          <ul className="divide-y">
            {staff.data.map((s) => {
              const designation = pickText(s.designation, locale).text;
              return (
                <li
                  key={s.staffProfileId}
                  className="flex flex-wrap items-center justify-between gap-3 py-2"
                  data-testid="website-staff-option"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium break-words">{pickText(s.name, locale).text}</span>
                    {designation && (
                      <span className="text-muted-foreground text-sm break-words">
                        {designation}
                      </span>
                    )}
                  </span>
                  {s.personId ? (
                    <Pill tone="success">{t('added')}</Pill>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={add.isPending}
                      onClick={() => add.mutate(s)}
                    >
                      {t('addOne')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
