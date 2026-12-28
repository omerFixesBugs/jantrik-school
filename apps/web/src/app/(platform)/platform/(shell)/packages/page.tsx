'use client';

import {
  PACKAGE_MAX_BANDS,
  PLATFORM_MODULES,
  formatCount,
  formatDate,
  formatTime,
  type PlatformPackage,
} from '@jantrik/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, Field, TextField, ToggleField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { fieldErrorsOf, usePlatformError } from '@/components/platform/institute-kit';
import { PackageSummary, packageName } from '@/components/platform/package-kit';
import { TakaInput } from '@/components/platform/plan-fields';
import { FormDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import {
  addBand,
  newPackageForm,
  packageFormOf,
  packageFromForm,
  removeBand,
  toggleModule,
  type PackageForm,
} from '@/lib/platform/package-form';
import { platformApi } from '@/lib/platform/platform-api';

const QUERY_KEY = ['platform-packages'];

/**
 * The list's packages (self-serve step 2c, docs/plans/self-serve-saas.md → SS-2c.1 to SS-2c.3):
 * Jantrik's own, made here, never deleted (off sale hides one from the plan form). Every change is
 * audited. A change never reaches an institute: its plan keeps the copy it was saved with until
 * "Use the list package" on its plan.
 */
export default function PlatformPackagesPage() {
  const t = useTranslations('platformPackages');
  const explain = usePlatformError();
  const [editing, setEditing] = useState<PlatformPackage | 'new' | null>(null);
  const q = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => platformApi<PlatformPackage[]>('/platform/packages'),
  });
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-heading text-2xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground max-w-prose">{t('hint')}</p>
        </div>
        <Button onClick={() => setEditing('new')} data-testid="new-package">
          <PlusIcon aria-hidden />
          {t('newPackage')}
        </Button>
      </div>
      {q.isPending ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{explain(q.error)}</AlertDescription>
        </Alert>
      ) : q.data.length === 0 ? (
        <p className="text-muted-foreground rounded-xl border border-dashed px-4 py-8 text-center">
          {t('empty')}
        </p>
      ) : (
        <ol className="flex flex-col gap-3" data-testid="package-list">
          {q.data.map((p, i) => (
            <PackageCard
              key={p.id}
              pkg={p}
              first={i === 0}
              last={i === q.data.length - 1}
              onEdit={() => setEditing(p)}
            />
          ))}
        </ol>
      )}
      {editing && (
        <PackageDialog pkg={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function PackageCard({
  pkg,
  first,
  last,
  onEdit,
}: {
  pkg: PlatformPackage;
  first: boolean;
  last: boolean;
  onEdit: () => void;
}) {
  const t = useTranslations('platformPackages');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  const move = useMutation({
    mutationFn: (direction: 'UP' | 'DOWN') =>
      platformApi<PlatformPackage[]>(`/platform/packages/${pkg.id}/move`, {
        method: 'POST',
        json: { direction },
      }),
    onSuccess: (list) => queryClient.setQueryData(QUERY_KEY, list),
    onError: (e) => toast.error(explain(e)),
  });
  const other = locale === 'bn' ? pkg.nameEn : pkg.nameBn;
  const changed = new Date(pkg.updatedAt);
  return (
    <li
      className="bg-card flex flex-col gap-3 rounded-xl border p-4"
      data-testid={`package-${pkg.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{packageName(pkg, locale)}</h2>
            {pkg.onSale ? (
              <Pill tone="success">{t('onSale')}</Pill>
            ) : (
              <Pill tone="neutral">{t('offSale')}</Pill>
            )}
          </div>
          <p className="text-muted-foreground text-sm">{other}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            disabled={first || move.isPending}
            onClick={() => move.mutate('UP')}
            aria-label={t('moveUp', { name: packageName(pkg, locale) })}
            data-testid="package-up"
          >
            <ArrowUpIcon aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={last || move.isPending}
            onClick={() => move.mutate('DOWN')}
            aria-label={t('moveDown', { name: packageName(pkg, locale) })}
            data-testid="package-down"
          >
            <ArrowDownIcon aria-hidden />
          </Button>
          <Button variant="outline" onClick={onEdit} data-testid="edit-package">
            <PencilIcon aria-hidden />
            {t('edit')}
          </Button>
        </div>
      </div>
      <PackageSummary pkg={pkg} locale={locale} />
      <p className="text-muted-foreground text-sm">
        {t('institutes', { count: pkg.institutes, n: formatCount(pkg.institutes, locale) })}
        {' · '}
        {pkg.updatedBy
          ? t('changedBy', {
              name: pkg.updatedBy,
              date: `${formatDate(changed, locale, 'medium')} · ${formatTime(changed, locale)}`,
            })
          : t('changedAt', {
              date: `${formatDate(changed, locale, 'medium')} · ${formatTime(changed, locale)}`,
            })}
      </p>
    </li>
  );
}

function PackageDialog({ pkg, onClose }: { pkg: PlatformPackage | null; onClose: () => void }) {
  const t = useTranslations('platformPackages');
  const tModules = useTranslations('platformInstitutes.modules');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<PackageForm>(() =>
    pkg ? packageFormOf(pkg) : newPackageForm(),
  );
  const [problems, setProblems] = useState<Set<string>>(new Set());
  const save = useMutation({
    mutationFn: (body: ReturnType<typeof packageFromForm>) =>
      pkg
        ? platformApi<PlatformPackage>(`/platform/packages/${pkg.id}`, {
            method: 'PUT',
            // The version the form was loaded with: changed meanwhile, 409 STALE.
            json: { ...body, updatedAt: pkg.updatedAt },
          })
        : platformApi<PlatformPackage>('/platform/packages', { method: 'POST', json: body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.success(pkg ? t('saved') : t('created'));
      onClose();
    },
    onError: (e) => {
      setProblems(fieldErrorsOf(e));
      toast.error(explain(e));
      // Changed by someone meanwhile (409 STALE): the list shows their version once reopened.
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const err = (path: string) => problems.has(path);
  const last = form.bands.length - 1;
  const setBand = (i: number, change: Partial<PackageForm['bands'][number]>) =>
    setForm({ ...form, bands: form.bands.map((b, n) => (n === i ? { ...b, ...change } : b)) });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={pkg ? t('editTitle', { name: packageName(pkg, locale) }) : t('newTitle')}
      description={t('dialogHint')}
      submitLabel={pkg ? t('save') : t('create')}
      pending={save.isPending}
      noValidate
      onSubmit={() => {
        const invalid = new Set<string>();
        const body = packageFromForm(form, invalid);
        setProblems(invalid);
        if (invalid.size === 0) save.mutate(body);
      }}
      testId="package-dialog"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id="package-name-bn"
          label={t('nameBn')}
          value={form.nameBn}
          onChange={(v) => setForm({ ...form, nameBn: v })}
          required
          error={err('nameBn') ? t('errorName') : null}
        />
        <TextField
          id="package-name-en"
          label={t('nameEn')}
          value={form.nameEn}
          onChange={(v) => setForm({ ...form, nameEn: v })}
          required
          error={err('nameEn') ? t('errorName') : null}
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('modules')}</legend>
        <p className="text-muted-foreground text-sm">{t('modulesHint')}</p>
        <div className="flex flex-wrap gap-2" data-testid="package-modules">
          {PLATFORM_MODULES.map((m) => (
            <ChoiceChip
              key={m}
              type="checkbox"
              name="package-modules"
              checked={form.modules.includes(m)}
              onChange={(on) => setForm(toggleModule(form, m, on))}
            >
              {tModules(m)}
            </ChoiceChip>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2" data-testid="package-bands">
        <legend className="mb-1 text-sm font-medium">{t('bands')}</legend>
        <p className="text-muted-foreground text-sm">{t('bandsHint')}</p>
        <ol className="flex flex-col gap-2">
          {form.bands.map((b, i) => {
            const countId = `band-${i}-count`;
            const priceId = `band-${i}-price`;
            const countWrong = err(`bands.${i}.upToStudents`);
            const priceWrong = err(`bands.${i}.pricePaisa`);
            return (
              <li key={i} className="flex flex-wrap items-end gap-2 rounded-lg border p-2.5">
                {i === last ? (
                  <p className="flex min-h-(--control-h) flex-1 basis-40 items-center text-sm font-medium">
                    {last === 0 ? t('bandEveryone') : t('bandTheRest')}
                  </p>
                ) : (
                  <Field
                    id={countId}
                    label={t('upTo')}
                    error={countWrong ? t('errorCount') : null}
                    className="flex-1 basis-40"
                  >
                    <Input
                      id={countId}
                      inputMode="numeric"
                      dir="ltr"
                      value={b.upTo}
                      onChange={(e) => setBand(i, { upTo: e.target.value })}
                      aria-invalid={countWrong ? true : undefined}
                      aria-describedby={countWrong ? `${countId}-error` : undefined}
                    />
                  </Field>
                )}
                <Field
                  id={priceId}
                  label={t('bandPrice')}
                  error={priceWrong ? t('errorPrice') : null}
                  className="flex-1 basis-40"
                >
                  <TakaInput
                    id={priceId}
                    value={b.price}
                    onChange={(v) => setBand(i, { price: v })}
                    placeholder=""
                    invalid={priceWrong}
                    describedBy={[priceWrong ? `${priceId}-error` : null]}
                  />
                </Field>
                {i !== last && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setForm(removeBand(form, i))}
                    aria-label={t('removeBand')}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={form.bands.length >= PACKAGE_MAX_BANDS}
          onClick={() => setForm(addBand(form))}
          data-testid="add-band"
        >
          <PlusIcon aria-hidden />
          {t('addBand')}
        </Button>
      </fieldset>
      <ToggleField
        id="package-on-sale"
        checked={form.onSale}
        onChange={(onSale) => setForm({ ...form, onSale })}
        label={t('onSaleLabel')}
        hint={t('onSaleHint')}
      />
    </FormDialog>
  );
}
