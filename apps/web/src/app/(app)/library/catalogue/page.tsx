'use client';

import { formatCount, type LibraryTitlesPage } from '@jantrik/shared';
import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SelectField, TextField } from '@/components/form-kit';
import {
  BackLink,
  LibraryNotice,
  useLibraryAccess,
  useLibraryCategories,
  useLibraryError,
  useLibraryQuery,
} from '@/components/library/kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idPart } from '@/lib/documents/ids';
import { useDebounced } from '@/lib/hooks';
import { displayName } from '@/lib/names';

/**
 * The catalogue (P2-4.3): every staff member searches by title, author, ISBN or a copy's accession
 * number (a scanned label finds its book); OWNER/ADMIN add titles.
 */
export default function CataloguePage() {
  return (
    <PageGate page="library">
      <Catalogue />
    </PageGate>
  );
}

function Catalogue() {
  const t = useTranslations('library.catalogue');
  const tl = useTranslations('library.common');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const access = useLibraryAccess();
  const categories = useLibraryCategories();
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const term = useDebounced(q.trim(), 300);
  const params = new URLSearchParams({ page: String(page), pageSize: '50' });
  if (term) params.set('q', term);
  if (categoryId) params.set('categoryId', categoryId);
  const list = useLibraryQuery<LibraryTitlesPage>(`/library/titles?${params}`);
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackLink href="/library" label={tl('back')} />
        {access.data?.manage && (
          <ButtonLink href="/library/catalogue/new" data-testid="new-title">
            <PlusIcon aria-hidden />
            {t('newTitle')}
          </ButtonLink>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          id="catalogue-q"
          label={t('search')}
          hint={t('searchHint')}
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          type="search"
          inputMode="search"
          className="min-w-56 flex-1"
        />
        <SelectField
          id="catalogue-category"
          label={t('category')}
          value={categoryId}
          onChange={(v) => {
            setCategoryId(v);
            setPage(1);
          }}
          placeholder={t('allCategories')}
          options={(categories.data ?? []).map((c) => ({
            value: c.id,
            label: displayName(c.nameBn, c.nameEn, locale),
          }))}
        />
      </div>

      {list.isError ? (
        <LibraryNotice>{describe(list.error)}</LibraryNotice>
      ) : !list.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : list.data.items.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {term || categoryId ? t('noMatch') : t('empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="title-list">
          {list.data.items.map((b) => (
            <li key={b.id}>
              <Link
                href={`/library/catalogue/${idPart(b.id)}`}
                className="bg-card hover:bg-muted flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 shadow-xs transition-colors"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium break-words">{b.title}</span>
                  <span className="text-muted-foreground text-sm break-words">
                    {[
                      b.authors,
                      b.category ? displayName(b.category.nameBn, b.category.nameEn, locale) : null,
                      b.shelf ? t('shelf', { shelf: b.shelf }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="text-sm tabular-nums" data-testid="title-available">
                  {t('available', {
                    available: formatCount(b.available, locale),
                    copies: formatCount(b.copies, locale),
                  })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {list.data && pages > 1 && (
        <div className="flex items-center justify-between gap-2">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t('prev')}
          </Button>
          <span className="text-muted-foreground text-sm">
            {t('page', { page: formatCount(page, locale), pages: formatCount(pages, locale) })}
          </span>
          <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            {t('next')}
          </Button>
        </div>
      )}
    </div>
  );
}
