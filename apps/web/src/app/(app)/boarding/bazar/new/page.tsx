'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BAZAR_CATEGORIES,
  BAZAR_LIMITS,
  BAZAR_MAX_PHOTOS,
  BAZAR_METHODS,
  bazarWindow,
  formatTaka,
  type BazarBuyer,
  type BazarCategory,
  type BazarEntryView,
  type BazarMethod,
} from '@jantrik/shared';
import { CameraIcon, ChevronLeftIcon, RotateCwIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useBazarError, useBazarLabels } from '@/components/boarding/bazar-kit';
import { BoardingTabs, FormError } from '@/components/boarding/kit';
import { MoneyField } from '@/components/fees/money-field';
import { ChoiceChip, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { ChooseImageButton, imageForm } from '@/components/image-upload';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import {
  bazarAttemptAfter,
  bazarEntryBody,
  bazarFieldsLocked,
  bazarFormProblem,
  bazarKeys,
  bazarPersonName,
  defaultBuyer,
  orderBuyers,
  sendPendingPhotos,
  type BazarBuyerChoice,
  type PendingPhoto,
} from '@/lib/bazar';
import { useMeContext } from '@/lib/hooks';
import { randomId } from '@/lib/uuid';

export default function NewBazarEntryPage() {
  return (
    <PageGate page="boarding">
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Suspense>
          <NewEntry />
        </Suspense>
      </div>
    </PageGate>
  );
}

/** A photo on the form, with its preview (an object URL, revoked when it goes). */
type FormPhoto = PendingPhoto & { preview: string };

/**
 * A new bazar expense (build program item 8), phone first: the day, what was bought, how much,
 * who bought it (the person entering, by default, when they are staff: BZ-8), and the shop's memo
 * photographed with the phone's camera. The entry is saved first (idempotent: after a lost
 * connection the fields stay locked and saving again sends the same entry with the same request
 * id, so it is stored once, BZ-15), then each photo is sent on its own, so a slow line loses at
 * most one photo, which is sent again with the same request id.
 */
function NewEntry() {
  const t = useTranslations('boarding.bazar.form');
  const tCommon = useTranslations('boarding.bazar.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const me = session?.user.id;
  const { data: context } = useMeContext();
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const describe = useBazarError();
  const labels = useBazarLabels();
  const buyers = useQuery({
    queryKey: bazarKeys.buyers(tenantId),
    queryFn: () => client.api<BazarBuyer[]>('/boarding/bazar/buyers'),
  });

  const [spentOn, setSpentOn] = useState(params.get('date') ?? context?.today ?? '');
  const [category, setCategory] = useState<BazarCategory>('BAZAR');
  const [items, setItems] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [method, setMethod] = useState<BazarMethod>('CASH');
  const [reference, setReference] = useState('');
  const [buyerKind, setBuyerKind] = useState<BazarBuyerChoice['kind']>('name');
  const [buyerUserId, setBuyerUserId] = useState('');
  const [buyerName, setBuyerName] = useState('');
  const [shopName, setShopName] = useState('');
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<FormPhoto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<BazarEntryView | null>(null);
  // A save whose answer never came: its request id, sent again with the same fields (BZ-15).
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [buyerDefaulted, setBuyerDefaulted] = useState(false);

  // The day once the context has it (a link may name another).
  if (spentOn === '' && context?.today) setSpentOn(params.get('date') ?? context.today);
  // The buyer, once the list is here: the person entering when they are staff (BZ-8), unless a
  // name was typed meanwhile.
  if (!buyerDefaulted && buyers.data) {
    setBuyerDefaulted(true);
    const mine = defaultBuyer(buyers.data, me);
    if (mine && buyerName === '') {
      setBuyerKind('staff');
      setBuyerUserId(mine);
    }
  }

  // Every preview made here, revoked when the page goes.
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const buyer: BazarBuyerChoice =
    buyerKind === 'staff'
      ? { kind: 'staff', userId: buyerUserId }
      : { kind: 'name', name: buyerName };
  const form = { amountPaisa: amount, items, buyer, method, reference };

  const addPhoto = (file: File) => {
    if (photos.length >= BAZAR_MAX_PHOTOS) return;
    const preview = URL.createObjectURL(file);
    previews.current.add(preview);
    const photo: FormPhoto = {
      key: randomId(),
      file,
      requestId: randomId(),
      state: 'waiting',
      preview,
    };
    setPhotos((list) => [...list, photo]);
  };
  const removePhoto = (photo: FormPhoto) => {
    URL.revokeObjectURL(photo.preview);
    previews.current.delete(photo.preview);
    setPhotos((list) => list.filter((p) => p.key !== photo.key));
  };

  const sendPhotos = async (entry: BazarEntryView, list: FormPhoto[]) => {
    const ok = await sendPendingPhotos(
      list,
      (p) =>
        client.api(`/boarding/bazar/entries/${entry.id}/photos?requestId=${p.requestId}`, {
          method: 'POST',
          body: imageForm(p.file),
        }),
      (key, state) => setPhotos((all) => all.map((p) => (p.key === key ? { ...p, state } : p))),
    );
    await queryClient.invalidateQueries({ queryKey: ['boarding', 'bazar'] });
    if (ok) {
      toast.success(t('saved', { amount: formatTaka(entry.amountPaisa, locale) }));
      router.push(`/boarding/bazar?date=${entry.spentOn}`);
    } else {
      setError(t('photosFailed'));
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const problem = bazarFormProblem(form);
    if (problem) {
      setError(t(`problem.${problem}`));
      return;
    }
    const id = pendingId ?? randomId();
    setSaving(true);
    try {
      const entry = await client.api<BazarEntryView>('/boarding/bazar/entries', {
        method: 'POST',
        json: bazarEntryBody({ ...form, spentOn, category, shopName, note }, id),
      });
      setPendingId(null);
      setSaved(entry);
      await sendPhotos(entry, photos);
    } catch (err) {
      setPendingId(bazarAttemptAfter(err, id));
      setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  const retry = async () => {
    if (!saved) return;
    setError(null);
    setSaving(true);
    try {
      await sendPhotos(saved, photos);
    } finally {
      setSaving(false);
    }
  };

  const staff = orderBuyers(buyers.data ?? [], me);
  const locked = bazarFieldsLocked({ saving, saved: saved !== null, pendingId });
  const allowed = context?.today ? bazarWindow(context.today) : null;

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex max-w-xl flex-col gap-(--gap)"
      noValidate
      data-testid="bazar-form"
    >
      <Link
        href={`/boarding/bazar${spentOn ? `?date=${spentOn}` : ''}`}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {tCommon('back')}
      </Link>

      <SectionCard id="bazar-what" title={t('title')}>
        <TextField
          id="bazar-date"
          type="date"
          label={t('date')}
          hint={t('dateHint')}
          value={spentOn}
          onChange={setSpentOn}
          min={allowed?.from}
          max={allowed?.to}
          required
          disabled={locked}
        />
        <fieldset className="flex flex-col gap-2" disabled={locked}>
          <legend className="mb-2 text-sm font-medium">{t('category')}</legend>
          <div className="flex flex-wrap gap-2">
            {BAZAR_CATEGORIES.map((c) => (
              <ChoiceChip
                key={c}
                type="radio"
                name="bazar-category"
                checked={category === c}
                onChange={() => setCategory(c)}
              >
                {labels.category(c)}
              </ChoiceChip>
            ))}
          </div>
        </fieldset>
        <TextField
          id="bazar-items"
          label={t('items')}
          hint={t('itemsHint')}
          value={items}
          onChange={setItems}
          maxLength={BAZAR_LIMITS.items}
          autoComplete="off"
          required
          disabled={locked}
        />
        <MoneyField
          id="bazar-amount"
          label={t('amount')}
          valuePaisa={amount}
          onChange={setAmount}
          required
          disabled={locked}
          testId="bazar-amount"
        />
        <SelectField
          id="bazar-method"
          label={t('method')}
          value={method}
          onChange={(v) => setMethod(v as BazarMethod)}
          options={BAZAR_METHODS.map((m) => ({ value: m, label: labels.method(m) }))}
          disabled={locked}
        />
        {method !== 'CASH' && (
          <TextField
            id="bazar-reference"
            label={t('reference')}
            hint={t('referenceHint')}
            value={reference}
            onChange={setReference}
            maxLength={30}
            autoComplete="off"
            disabled={locked}
          />
        )}
      </SectionCard>

      <SectionCard id="bazar-who" title={t('buyer')}>
        <fieldset className="flex flex-wrap gap-2" aria-label={t('buyer')} disabled={locked}>
          <ChoiceChip
            type="radio"
            name="bazar-buyer"
            checked={buyerKind === 'name'}
            onChange={() => setBuyerKind('name')}
          >
            {t('buyerTyped')}
          </ChoiceChip>
          <ChoiceChip
            type="radio"
            name="bazar-buyer"
            checked={buyerKind === 'staff'}
            onChange={() => setBuyerKind('staff')}
          >
            {t('buyerStaff')}
          </ChoiceChip>
        </fieldset>
        {buyerKind === 'name' ? (
          <TextField
            id="bazar-buyer-name"
            label={t('buyerName')}
            value={buyerName}
            onChange={setBuyerName}
            maxLength={BAZAR_LIMITS.buyerName}
            autoComplete="off"
            required
            disabled={locked}
          />
        ) : (
          <SelectField
            id="bazar-buyer-staff"
            label={t('buyerPick')}
            value={buyerUserId}
            onChange={setBuyerUserId}
            placeholder="—"
            options={staff.map((b) => ({ value: b.userId, label: bazarPersonName(b, locale) }))}
            required
            disabled={locked}
          />
        )}
        <TextField
          id="bazar-shop"
          label={t('shop')}
          value={shopName}
          onChange={setShopName}
          maxLength={BAZAR_LIMITS.shop}
          autoComplete="off"
          disabled={locked}
        />
        <TextField
          id="bazar-note"
          label={t('note')}
          value={note}
          onChange={setNote}
          maxLength={BAZAR_LIMITS.note}
          autoComplete="off"
          disabled={locked}
        />
      </SectionCard>

      <SectionCard id="bazar-photos" title={t('photos')}>
        <p className="text-muted-foreground text-sm">{t('photosHint')}</p>
        {photos.length > 0 && (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="bazar-form-photos">
            {photos.map((p, i) => (
              <li key={p.key} className="relative flex flex-col gap-1" data-state={p.state}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a local preview */}
                <img
                  src={p.preview}
                  alt={t('photoAlt', { n: i + 1 })}
                  className="bg-muted aspect-[3/4] w-full rounded-md border object-cover"
                />
                <span className="text-muted-foreground text-xs" data-testid="bazar-photo-state">
                  {t(
                    p.state === 'waiting'
                      ? 'photoWaiting'
                      : p.state === 'sending'
                        ? 'photoSending'
                        : p.state === 'done'
                          ? 'photoDone'
                          : 'photoFailed',
                  )}
                </span>
                {!saved && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="bg-card absolute end-1 top-1 size-11 p-0"
                    aria-label={t('removePhoto', { n: i + 1 })}
                    onClick={() => removePhoto(p)}
                  >
                    <XIcon aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!saved && photos.length < BAZAR_MAX_PHOTOS && (
          <div className="flex flex-wrap gap-2">
            <ChooseImageButton
              opaque
              capture="environment"
              onChoose={addPhoto}
              onTooLarge={() => toast.error(t('tooLarge'))}
              disabled={saving}
              testId="bazar-take-photo"
            >
              <CameraIcon aria-hidden />
              {t('takePhoto')}
            </ChooseImageButton>
            <ChooseImageButton
              opaque
              onChoose={addPhoto}
              onTooLarge={() => toast.error(t('tooLarge'))}
              disabled={saving}
              testId="bazar-choose-photo"
            >
              {t('choosePhoto')}
            </ChooseImageButton>
          </div>
        )}
      </SectionCard>

      <FormError error={error} />
      {pendingId && !saving && (
        <p className="text-muted-foreground text-sm" role="status" data-testid="bazar-pending">
          {t('pending')}
        </p>
      )}
      {saved ? (
        <div className="flex flex-wrap gap-2">
          {photos.some((p) => p.state === 'failed') && (
            <Button
              type="button"
              onClick={() => void retry()}
              disabled={saving}
              className="min-h-11"
              data-testid="bazar-retry-photos"
            >
              <RotateCwIcon aria-hidden />
              {saving ? t('sendingPhotos') : t('retryPhotos')}
            </Button>
          )}
          <ButtonLink
            href={`/boarding/bazar/entries/${saved.id}`}
            variant="outline"
            className="min-h-11"
          >
            {t('openEntry')}
          </ButtonLink>
        </div>
      ) : (
        <Button
          type="submit"
          disabled={saving}
          aria-busy={saving || undefined}
          className="min-h-11"
          data-testid="bazar-save"
        >
          {saving ? t('saving') : t('save')}
        </Button>
      )}
    </form>
  );
}
