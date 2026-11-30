'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  type DocumentTemplateItem,
  type ExamDetail,
  type MarksheetIssueResult,
} from '@jantrik/shared';
import { BadgeCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SectionCard, SelectField, ToggleField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { documentKeys, useDocumentError } from '@/lib/documents/api';
import { useExamQuery } from '@/lib/exams/api';
import { useName } from './kit';
import { PrintToolbar } from './print-pages';
import { MarksheetPapers, useFacesReady } from './report-card';

/** A marksheet prints on the report card's page: A4 portrait. */
const fitsMarksheet = (t: DocumentTemplateItem) => t.page === 'A4' && t.orientation === 'PORTRAIT';

/**
 * Issue a published class's marksheets, or one section's (sprint 1 P9b, Task 14; OWNER/ADMIN):
 * the design, whether to replace the live ones, then the issued papers with their serials and QR,
 * ready to print. Printing one again is the register's.
 */
export function MarksheetIssuePage() {
  const t = useTranslations('exams.marksheets');
  const locale = useLocale() as Locale;
  const name = useName();
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const examClassId = params.get('class') ?? '';
  const sectionId = params.get('section');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const exam = useExamQuery<ExamDetail>(`/exams/${id}`);
  const roster = useExamQuery<{ section: { id: string; name: string } }[]>(
    sectionId ? `/exams/${id}/candidates?sectionId=${sectionId}` : null,
  );
  const templates = useQuery({
    queryKey: documentKeys.templates(tenantId, 'MARKSHEET', false),
    queryFn: () => client.api<DocumentTemplateItem[]>('/documents/templates?kind=MARKSHEET'),
    enabled: !!tenantId,
  });
  const usable = (templates.data ?? []).filter(fitsMarksheet);
  const [picked, setPicked] = useState('');
  const templateId = picked || (usable.find((x) => x.isDefault) ?? usable[0])?.id || '';
  const [replace, setReplace] = useState(false);
  const [result, setResult] = useState<MarksheetIssueResult | null>(null);
  const issue = useMutation({
    mutationFn: () =>
      client.api<MarksheetIssueResult>(`/exams/${id}/classes/${examClassId}/marksheets`, {
        method: 'POST',
        json: { ...(sectionId ? { sectionId } : {}), templateId, replace },
      }),
    onSuccess: (r) => {
      setResult(r);
      void queryClient.invalidateQueries({ queryKey: documentKeys.all(tenantId) });
    },
  });
  const ready = useFacesReady(result?.template ?? null);

  const examClass = exam.data?.classes.find((c) => c.id === examClassId);
  const sectionName = roster.data?.[0]?.section.name ?? null;
  const heading = exam.data
    ? [name(exam.data), examClass ? name(examClass.classLevel) : null, sectionName]
        .filter(Boolean)
        .join(' · ')
    : '';
  const error = issue.error
    ? issue.error instanceof ApiError && issue.error.code === 'TOO_MANY'
      ? t('tooMany')
      : explain(issue.error)
    : null;

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <PrintToolbar examId={id} disabled={!result || result.papers.length === 0 || !ready} />
      <div className="print:hidden">
        <SectionCard id="marksheet-issue" title={t('title')} hint={t('hint')}>
          {heading && (
            <p className="font-medium" data-testid="marksheet-issue-for">
              {heading}
            </p>
          )}
          {templates.isPending ? (
            <Skeleton className="h-24 rounded-xl" />
          ) : usable.length === 0 ? (
            <Alert data-testid="marksheet-no-design">
              <AlertDescription>
                <p>{t('noDesign')}</p>
                <Link href="/documents" className="text-primary font-medium underline">
                  {t('openDocuments')}
                </Link>
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex flex-col gap-4">
              <SelectField
                id="marksheet-design"
                label={t('design')}
                value={templateId}
                onChange={setPicked}
                options={usable.map((x) => ({
                  value: x.id,
                  label: x.isDefault ? t('mainDesign', { name: x.name }) : x.name,
                }))}
              />
              <ToggleField
                id="marksheet-replace"
                checked={replace}
                onChange={setReplace}
                label={t('replace')}
                hint={t('replaceHint')}
              />
              <div>
                <Button
                  onClick={() => issue.mutate()}
                  disabled={!templateId || !examClassId || issue.isPending}
                  data-testid="marksheet-issue-submit"
                >
                  <BadgeCheckIcon aria-hidden />
                  {t('issue')}
                </Button>
              </div>
            </div>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {result && (
            <ul className="flex flex-col gap-1 text-sm" data-testid="marksheet-result">
              <li className="font-medium" data-testid="marksheet-issued-count">
                {result.issued.length > 0
                  ? t('issued', { count: formatCount(result.issued.length, locale) })
                  : t('nothingNew')}
              </li>
              {result.replaced.length > 0 && (
                <li>{t('replaced', { count: formatCount(result.replaced.length, locale) })}</li>
              )}
              {result.alreadyIssued.length > 0 && (
                <li data-testid="marksheet-already">
                  {t('alreadyIssued', { count: formatCount(result.alreadyIssued.length, locale) })}{' '}
                  <Link href="/documents/register" className="text-primary underline">
                    {t('register')}
                  </Link>
                </li>
              )}
              {result.skipped.length > 0 && (
                <li className="text-warning">
                  {t('skipped', { count: formatCount(result.skipped.length, locale) })}
                </li>
              )}
            </ul>
          )}
        </SectionCard>
      </div>
      {result && result.papers.length > 0 && (
        <MarksheetPapers template={result.template} papers={result.papers} />
      )}
    </div>
  );
}
