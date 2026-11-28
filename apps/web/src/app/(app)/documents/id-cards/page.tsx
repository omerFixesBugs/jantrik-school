'use client';

import { useQuery } from '@tanstack/react-query';
import {
  PRINT_MAX_STUDENTS,
  defaultSheet,
  formatCount,
  type DocumentTemplateDetail,
  type DocumentTemplateItem,
  type SetupClassLevel,
  type SetupSection,
} from '@jantrik/shared';
import { PlusIcon, PrinterIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { ChoiceChip, SectionCard, SelectField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { documentKeys } from '@/lib/documents/api';
import { useLabel, useMeContext } from '@/lib/hooks';

type Paper = 'sheet' | 'card';
type Sides = 'both' | 'front' | 'back';
type Duplex = 'long' | 'short' | 'none';

/**
 * Print ID cards (sprint 1 P8): a section of this year, a template (its main design first), the
 * paper (A4 sheets or a card printer), the sides and the printer's flip; a section over 100 is
 * offered in parts (decision P8-J). "Prepare" opens the print page.
 */
export default function IdCardsPage() {
  const t = useTranslations('documents.idCards');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const router = useRouter();
  const { client, session } = useAuth();
  const { data: context } = useMeContext();
  const tenantId = session?.tenant?.id;
  const yearId = context?.academicYear?.id;

  const classes = useQuery({
    queryKey: ['setup', tenantId, 'class-levels'],
    queryFn: () => client.api<SetupClassLevel[]>('/setup/class-levels'),
  });
  const sections = useQuery({
    queryKey: ['setup', tenantId, 'sections', yearId],
    queryFn: () => client.api<SetupSection[]>(`/setup/sections?academicYearId=${yearId}`),
    enabled: !!yearId,
  });
  const templates = useQuery({
    queryKey: documentKeys.templates(tenantId, 'ID_CARD', false),
    queryFn: () => client.api<DocumentTemplateItem[]>('/documents/templates?kind=ID_CARD'),
  });

  const [classId, setClassId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [chosenTemplate, setChosenTemplate] = useState('');
  const [paper, setPaper] = useState<Paper>('sheet');
  const [sides, setSides] = useState<Sides>('both');
  const [duplex, setDuplex] = useState<Duplex | ''>('');
  const [part, setPart] = useState(1);

  const list = templates.data ?? [];
  const templateId = chosenTemplate || list.find((x) => x.isDefault)?.id || list[0]?.id || '';
  const detail = useQuery({
    queryKey: [...documentKeys.all(tenantId), 'template', templateId],
    queryFn: () => client.api<DocumentTemplateDetail>(`/documents/templates/${templateId}`),
    enabled: !!templateId,
  });
  const template = detail.data;
  const sheet = template
    ? (template.sheet ?? defaultSheet(template.page, template.orientation))
    : null;
  const twoSided = !!template?.back;
  const flip: Duplex = duplex || sheet?.duplex || 'long';

  const name = (x: { nameBn: string; nameEn: string }) => (locale === 'bn' ? x.nameBn : x.nameEn);
  const classOptions = (classes.data ?? [])
    .filter((c) => c.isActive)
    .map((c) => ({ value: c.id, label: name(c) }));
  const sectionOptions = (sections.data ?? [])
    .filter((s) => s.isActive && s.classLevelId === classId)
    .map((s) => ({ value: s.id, label: s.name }));
  const section = (sections.data ?? []).find((s) => s.id === sectionId);
  const count = section?.usage.enrolments ?? 0;
  const parts = Math.max(1, Math.ceil(count / PRINT_MAX_STUDENTS));

  const prepare = () => {
    const query = new URLSearchParams({
      template: templateId,
      section: sectionId,
      part: String(Math.min(part, parts)),
      paper: sheet ? paper : 'card',
      sides: twoSided ? sides : 'front',
      duplex: flip,
    });
    router.push(`/documents/id-cards/print?${query}`);
  };

  return (
    <PageGate page="documents">
      <SectionCard id="id-cards" title={t('title')} hint={t('hint')}>
        {templates.isPending || classes.isPending ? (
          <Skeleton className="h-48" />
        ) : list.length === 0 ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-muted-foreground">{t('noTemplate')}</p>
            <ButtonLink href="/documents" variant="outline">
              <PlusIcon aria-hidden />
              {t('addTemplate')}
            </ButtonLink>
          </div>
        ) : (
          <form
            className="flex max-w-2xl flex-col gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              prepare();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                id="id-cards-class"
                label={label('class_level', 'Class')}
                value={classId}
                onChange={(v) => {
                  setClassId(v);
                  setSectionId('');
                  setPart(1);
                }}
                options={classOptions}
                placeholder={t('choose')}
                required
              />
              <SelectField
                id="id-cards-section"
                label={label('section', 'Section')}
                value={sectionId}
                onChange={(v) => {
                  setSectionId(v);
                  setPart(1);
                }}
                options={sectionOptions}
                placeholder={t('choose')}
                disabled={!classId}
                required
              />
            </div>
            <SelectField
              id="id-cards-template"
              label={t('template')}
              value={templateId}
              onChange={setChosenTemplate}
              options={list.map((x) => ({ value: x.id, label: x.name }))}
              required
            />
            {sheet && (
              <Choice label={t('paper')} hint={t('paperHint')}>
                <SegmentedControl<Paper>
                  value={paper}
                  onChange={setPaper}
                  label={t('paper')}
                  testId="id-cards-paper"
                  options={[
                    {
                      value: 'sheet',
                      label: t('paperSheet', {
                        cols: formatCount(sheet.cols, locale),
                        rows: formatCount(sheet.rows, locale),
                      }),
                    },
                    { value: 'card', label: t('paperCard') },
                  ]}
                />
              </Choice>
            )}
            {twoSided && (
              <Choice label={t('sides')} hint={t('sidesHint')}>
                <SegmentedControl<Sides>
                  value={sides}
                  onChange={setSides}
                  label={t('sides')}
                  testId="id-cards-sides"
                  options={[
                    { value: 'both', label: t('sidesBoth') },
                    { value: 'front', label: t('sidesFront') },
                    { value: 'back', label: t('sidesBack') },
                  ]}
                />
              </Choice>
            )}
            {twoSided && sheet && paper === 'sheet' && sides !== 'front' && (
              <SelectField
                id="id-cards-duplex"
                label={t('duplex')}
                value={flip}
                onChange={(v) => setDuplex(v as Duplex)}
                options={[
                  { value: 'long', label: t('duplexLong') },
                  { value: 'short', label: t('duplexShort') },
                  { value: 'none', label: t('duplexNone') },
                ]}
              />
            )}
            {parts > 1 && (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 font-medium">{t('partsLabel')}</legend>
                <p className="text-muted-foreground text-sm">
                  {t('parts', { count: formatCount(count, locale) })}
                </p>
                <div className="flex flex-wrap gap-2" data-testid="id-cards-parts">
                  {Array.from({ length: parts }, (_, i) => (
                    <ChoiceChip
                      key={i}
                      type="radio"
                      name="id-cards-part"
                      checked={part === i + 1}
                      onChange={() => setPart(i + 1)}
                    >
                      {t('part', {
                        from: formatCount(i * PRINT_MAX_STUDENTS + 1, locale),
                        to: formatCount(Math.min(count, (i + 1) * PRINT_MAX_STUDENTS), locale),
                      })}
                    </ChoiceChip>
                  ))}
                </div>
              </fieldset>
            )}
            <div>
              <Button
                type="submit"
                disabled={!sectionId || !templateId || !template}
                data-testid="id-cards-prepare"
              >
                <PrinterIcon aria-hidden />
                {t('prepare')}
              </Button>
            </div>
          </form>
        )}
      </SectionCard>
    </PageGate>
  );
}

/** A titled choice (a segmented control names itself for screen readers). */
function Choice({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="font-medium">{label}</span>
      <div className="max-w-full overflow-x-auto">{children}</div>
      <p className="text-muted-foreground text-sm">{hint}</p>
    </div>
  );
}
