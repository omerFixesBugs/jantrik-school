'use client';

import { useMutation } from '@tanstack/react-query';
import {
  LIBRARY_LIMITS,
  LIBRARY_SETTING_RANGES,
  formatCount,
  formatDate,
  toAsciiDigits,
  type LibraryCategoryView,
  type LibraryKeeperView,
  type LibrarySettingsView,
  type LibraryStaffOption,
} from '@jantrik/shared';
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  InactiveBadge,
  SectionCard,
  SelectField,
  TextField,
  ToggleField,
} from '@/components/form-kit';
import { FormGrid } from '@/components/form-layout';
import {
  BackLink,
  LibraryNotice,
  useLibraryAccess,
  useLibraryCategories,
  useLibraryError,
  useLibraryQuery,
  useLibraryRefresh,
} from '@/components/library/kit';
import { PageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { displayName, displayUserName } from '@/lib/names';

/**
 * The library's settings (OWNER/ADMIN, P2-4.2, P2-4.3, P2-4.7): the loan rules and the accession
 * prefix, who keeps the library, and the categories (added, renamed, ordered, turned off; never
 * deleted).
 */
export default function LibrarySettingsPage() {
  return (
    <PageGate page="library">
      <SettingsGate />
    </PageGate>
  );
}

function SettingsGate() {
  const t = useTranslations('library.settings');
  const tc = useTranslations('library.common');
  const access = useLibraryAccess();
  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.manage) return <LibraryNotice>{t('adminOnly')}</LibraryNotice>;
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/library" label={tc('back')} />
      <Rules />
      <Keepers />
      <Categories />
    </div>
  );
}

type RuleKey =
  'studentLoanDays' | 'staffLoanDays' | 'studentMaxLoans' | 'staffMaxLoans' | 'maxRenewals';
const RULES: { key: RuleKey; range: { min: number; max: number } }[] = [
  { key: 'studentLoanDays', range: LIBRARY_SETTING_RANGES.loanDays },
  { key: 'staffLoanDays', range: LIBRARY_SETTING_RANGES.loanDays },
  { key: 'studentMaxLoans', range: LIBRARY_SETTING_RANGES.maxLoans },
  { key: 'staffMaxLoans', range: LIBRARY_SETTING_RANGES.maxLoans },
  { key: 'maxRenewals', range: LIBRARY_SETTING_RANGES.maxRenewals },
];

function Rules() {
  const q = useLibraryQuery<LibrarySettingsView>('/library/settings');
  if (!q.data) return <Skeleton className="h-64 rounded-xl" />;
  return <RulesForm key={q.data.updatedAt ?? 'defaults'} saved={q.data} />;
}

function RulesForm({ saved }: { saved: LibrarySettingsView }) {
  const t = useTranslations('library.settings');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const [v, setV] = useState<Record<RuleKey | 'accessionPrefix', string>>({
    studentLoanDays: String(saved.studentLoanDays),
    staffLoanDays: String(saved.staffLoanDays),
    studentMaxLoans: String(saved.studentMaxLoans),
    staffMaxLoans: String(saved.staffMaxLoans),
    maxRenewals: String(saved.maxRenewals),
    accessionPrefix: saved.accessionPrefix,
  });
  const [touched, setTouched] = useState(false);
  const num = (s: string) => Number(toAsciiDigits(s.trim()));
  const problems: Partial<Record<RuleKey | 'accessionPrefix', string>> = {};
  for (const r of RULES) {
    const n = num(v[r.key]);
    if (!v[r.key].trim() || !Number.isInteger(n) || n < r.range.min || n > r.range.max) {
      problems[r.key] = t('range', {
        min: formatCount(r.range.min, locale),
        max: formatCount(r.range.max, locale),
      });
    }
  }
  if (!/^[A-Z0-9]{0,8}$/.test(v.accessionPrefix.trim().toUpperCase())) {
    problems.accessionPrefix = t('prefixRule');
  }
  const save = useMutation({
    mutationFn: () =>
      client.api<LibrarySettingsView>('/library/settings', {
        method: 'PUT',
        json: {
          ...Object.fromEntries(RULES.map((r) => [r.key, num(v[r.key])])),
          accessionPrefix: v.accessionPrefix.trim().toUpperCase(),
        },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('saved'));
    },
    onError: (e) => toast.error(describe(e)),
  });
  const shown = touched ? problems : {};
  return (
    <SectionCard
      id="library-rules"
      title={t('rulesTitle')}
      hint={
        saved.updatedAt
          ? t('rulesSaved', { date: formatDate(saved.updatedAt, locale, 'medium') })
          : t('rulesDefaults')
      }
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (Object.keys(problems).length === 0) save.mutate();
        }}
      >
        <FormGrid>
          {RULES.map((r) => (
            <TextField
              key={r.key}
              id={`rule-${r.key}`}
              label={t(`rule.${r.key}`)}
              value={v[r.key]}
              onChange={(value) => setV((old) => ({ ...old, [r.key]: value }))}
              inputMode="numeric"
              error={shown[r.key]}
            />
          ))}
          <TextField
            id="rule-prefix"
            label={t('prefix')}
            hint={t('prefixHint', { next: saved.nextAccessionNo })}
            value={v.accessionPrefix}
            onChange={(value) => setV((old) => ({ ...old, accessionPrefix: value }))}
            maxLength={LIBRARY_LIMITS.accessionPrefix}
            autoCapitalize="characters"
            error={shown.accessionPrefix}
            className="font-mono"
          />
        </FormGrid>
        <div>
          <Button type="submit" disabled={save.isPending} data-testid="save-rules">
            {t('save')}
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}

function Keepers() {
  const t = useTranslations('library.settings');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const keepers = useLibraryQuery<LibraryKeeperView[]>('/library/keepers');
  const candidates = useLibraryQuery<LibraryStaffOption[]>('/library/keepers/candidates');
  const [pick, setPick] = useState('');
  const add = useMutation({
    mutationFn: (userId: string) =>
      client.api<LibraryKeeperView[]>('/library/keepers', { method: 'POST', json: { userId } }),
    onSuccess: () => {
      refresh();
      setPick('');
      toast.success(t('keeperAdded'));
    },
    onError: (e) => toast.error(describe(e)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) =>
      client.api<LibraryKeeperView[]>(`/library/keepers/${idPart(userId)}/remove`, {
        method: 'POST',
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('keeperRemoved'));
    },
    onError: (e) => toast.error(describe(e)),
  });
  const current = new Set((keepers.data ?? []).map((k) => k.userId));
  return (
    <SectionCard id="library-keepers" title={t('keepersTitle')} hint={t('keepersHint')}>
      {!keepers.data ? (
        <Skeleton className="h-20" />
      ) : keepers.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noKeepers')}</p>
      ) : (
        <ul className="flex flex-col divide-y" data-testid="keeper-list">
          {keepers.data.map((k) => (
            <li key={k.userId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="flex flex-col">
                <span className="font-medium">{displayUserName(k, locale)}</span>
                <span className="text-muted-foreground text-sm">
                  {t('keeperSince', { date: formatDate(k.addedAt, locale, 'medium') })}
                </span>
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => remove.mutate(k.userId)}
                disabled={remove.isPending}
              >
                {t('removeKeeper')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (pick) add.mutate(pick);
        }}
      >
        <SelectField
          id="keeper-pick"
          label={t('addKeeper')}
          value={pick}
          onChange={setPick}
          placeholder="—"
          options={(candidates.data ?? [])
            .filter((c) => !current.has(c.userId))
            .map((c) => ({ value: c.userId, label: displayUserName(c, locale) }))}
          className="min-w-56"
        />
        <Button type="submit" disabled={!pick || add.isPending}>
          <PlusIcon aria-hidden />
          {t('add')}
        </Button>
      </form>
    </SectionCard>
  );
}

function Categories() {
  const t = useTranslations('library.settings');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const categories = useLibraryCategories();
  const [editing, setEditing] = useState<LibraryCategoryView | 'new' | null>(null);
  const order = useMutation({
    mutationFn: (ids: string[]) =>
      client.api<LibraryCategoryView[]>('/library/categories/order', {
        method: 'PUT',
        json: { ids },
      }),
    onSuccess: refresh,
    onError: (e) => toast.error(describe(e)),
  });
  const toggle = useMutation({
    mutationFn: (c: LibraryCategoryView) =>
      client.api<LibraryCategoryView[]>(`/library/categories/${idPart(c.id)}`, {
        method: 'PATCH',
        json: { isActive: !c.isActive },
      }),
    onSuccess: refresh,
    onError: (e) => toast.error(describe(e)),
  });
  const list = categories.data ?? [];
  const move = (i: number, by: number) => {
    const ids = list.map((c) => c.id);
    const [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id!);
    order.mutate(ids);
  };
  return (
    <SectionCard
      id="library-categories"
      title={t('categoriesTitle')}
      hint={t('categoriesHint')}
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => setEditing('new')}
          disabled={list.length >= LIBRARY_LIMITS.categories}
        >
          <PlusIcon aria-hidden />
          {t('newCategory')}
        </Button>
      }
    >
      {!categories.data ? (
        <Skeleton className="h-40" />
      ) : (
        <ul className="flex flex-col divide-y">
          {list.map((c, i) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="flex items-center gap-2">
                <span className={c.isActive ? '' : 'text-muted-foreground'}>
                  {displayName(c.nameBn, c.nameEn, locale)}
                </span>
                <InactiveBadge active={c.isActive} />
              </span>
              <span className="flex flex-wrap items-center gap-1">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => move(i, -1)}
                  disabled={i === 0 || order.isPending}
                  aria-label={t('moveUp')}
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => move(i, 1)}
                  disabled={i === list.length - 1 || order.isPending}
                  aria-label={t('moveDown')}
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => setEditing(c)}
                  aria-label={t('rename')}
                >
                  <PencilIcon aria-hidden />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => toggle.mutate(c)}
                  disabled={toggle.isPending}
                >
                  {c.isActive ? t('turnOff') : t('turnOn')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <CategoryDialog
          category={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </SectionCard>
  );
}

function CategoryDialog({
  category,
  onClose,
}: {
  category: LibraryCategoryView | null;
  onClose: () => void;
}) {
  const t = useTranslations('library.settings');
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const [nameBn, setNameBn] = useState(category?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(category?.nameEn ?? '');
  const [active, setActive] = useState(category?.isActive ?? true);
  const [touched, setTouched] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      category
        ? client.api(`/library/categories/${idPart(category.id)}`, {
            method: 'PATCH',
            json: { nameBn: nameBn.trim(), nameEn: nameEn.trim() || null, isActive: active },
          })
        : client.api('/library/categories', {
            method: 'POST',
            json: { nameBn: nameBn.trim(), nameEn: nameEn.trim() || null },
          }),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={category ? t('rename') : t('newCategory')}
      submitLabel={t('save')}
      pending={save.isPending}
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (nameBn.trim()) save.mutate();
      }}
    >
      <TextField
        id="category-bn"
        label={t('nameBn')}
        value={nameBn}
        onChange={setNameBn}
        maxLength={LIBRARY_LIMITS.categoryName}
        error={touched && !nameBn.trim() ? t('required') : null}
        required
      />
      <TextField
        id="category-en"
        label={t('nameEn')}
        value={nameEn}
        onChange={setNameEn}
        maxLength={LIBRARY_LIMITS.categoryName}
      />
      {category && (
        <ToggleField
          id="category-active"
          checked={active}
          onChange={setActive}
          label={t('active')}
        />
      )}
    </FormDialog>
  );
}
