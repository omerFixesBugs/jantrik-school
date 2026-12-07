'use client';

import {
  formatBdPhone,
  formatDate,
  routineSlotKey,
  type RoutineCellView,
  type RoutineWeek,
  type RoutineWeekKind,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuthedImage } from '@/lib/authed-image';
import { displayName } from '@/lib/names';
import { cellsBySlot, routineColumns, type RoutineColumn } from '@/lib/routine/week';
import { cn } from '@/lib/utils';
import { useRoutineWeek } from './queries';
import {
  RoutineLoadError,
  personName,
  useDayNames,
  usePeriodWords,
  useRoutineWords,
  useSectionText,
  useValidity,
} from './text';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: readonly RoutineWeekKind[] = ['section', 'teacher', 'room', 'master', 'my'];

/**
 * `/routine/print?kind&id&versionId`: a week on A4 landscape under the institute's header (a
 * section's, a teacher's, a room's, one's own), or the master routine one page per day.
 */
export function RoutinePrint() {
  const t = useTranslations('routine.print');
  const params = useSearchParams();
  const rawKind = params.get('kind') as RoutineWeekKind | null;
  const kind = rawKind && KINDS.includes(rawKind) ? rawKind : null;
  const id = params.get('id');
  const versionId = params.get('versionId');
  const needsId = kind === 'section' || kind === 'teacher' || kind === 'room';
  const valid =
    kind !== null &&
    (!needsId || (id !== null && UUID_RE.test(id))) &&
    (versionId === null || UUID_RE.test(versionId));
  const q = useRoutineWeek(valid ? { kind: kind!, id, versionId } : null);
  if (!valid) {
    return (
      <Link href="/routine" className="text-link inline-flex min-h-11 items-center">
        {t('back')}
      </Link>
    );
  }
  if (q.isError) return <RoutineLoadError onRetry={() => void q.refetch()} />;
  if (q.isPending) return <Skeleton className="rounded-card h-96" />;
  return <PrintWeek week={q.data} id={id} />;
}

function PrintWeek({ week, id }: { week: RoutineWeek; id: string | null }) {
  const t = useTranslations('routine.print');
  const tCommon = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  const words = useRoutineWords();
  const validity = useValidity();
  const { long } = useDayNames();
  const back = `/routine?${new URLSearchParams({
    view: week.kind,
    ...(id ? { id } : {}),
    ...(week.version ? { version: week.version.id } : {}),
  })}`;
  const head = week.print.institute;
  const headTitle = (locale === 'bn' ? head.headTitleBn : head.headTitleEn) ?? t('head');
  const facts: { term: string; value: string }[] = [
    ...(week.section
      ? [
          {
            term: words.classLevel(),
            value: displayName(
              week.section.classLevel.nameBn,
              week.section.classLevel.nameEn,
              locale,
            ),
          },
          { term: words.section(), value: week.section.name },
        ]
      : []),
    ...(week.teacher
      ? [{ term: tCommon('teacher'), value: personName(week.teacher, locale) }]
      : []),
    ...(week.room ? [{ term: tCommon('room'), value: week.room.name }] : []),
    ...(week.version ? [{ term: t('validity'), value: validity(week.version) }] : []),
  ];
  const classTeacher = week.print.classTeacher ? personName(week.print.classTeacher, locale) : null;
  const title =
    week.kind === 'master'
      ? t('titleMaster')
      : week.kind === 'section'
        ? t('titleSection')
        : week.kind === 'room'
          ? t('titleRoom')
          : t('titleTeacher');
  const signatures =
    week.kind === 'section'
      ? [
          { role: t('classTeacher'), name: classTeacher },
          { role: headTitle, name: null },
        ]
      : [{ role: headTitle, name: null }];

  const pages: { key: string; day: number | null }[] =
    week.kind === 'master'
      ? week.days.map((d) => ({ key: String(d), day: d }))
      : [{ key: 'week', day: null }];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href={back}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {t('backToWeek')}
        </Link>
        <Button onClick={() => window.print()} data-testid="routine-print-button">
          <PrinterIcon aria-hidden />
          {t('printButton')}
        </Button>
      </div>
      {!week.version ? (
        <p className="text-muted-foreground">{tCommon('noRoutine')}</p>
      ) : (
        <article
          className="routine-print print-area bg-card flex flex-col gap-6 rounded-xl border p-6 shadow-xs print:gap-0 print:rounded-none print:border-0 print:p-0 print:shadow-none"
          data-testid="routine-print"
        >
          {pages.map((page) => (
            <div key={page.key} className="routine-print-page flex flex-col gap-3">
              <PrintHeader
                institute={head}
                title={page.day !== null ? `${title} · ${long(page.day)}` : title}
              >
                <dl className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm">
                  {facts.map((x) => (
                    <div key={x.term} className="flex gap-1">
                      <dt className="text-muted-foreground print:text-black">{x.term}:</dt>
                      <dd className="font-medium">{x.value}</dd>
                    </div>
                  ))}
                </dl>
              </PrintHeader>
              {page.day !== null ? (
                <MasterDayTable week={week} day={page.day} />
              ) : (
                <WeekPrintTable week={week} />
              )}
              {page.day === null && (
                <div
                  className={cn(
                    'routine-print-keep mt-8 grid gap-16 text-sm',
                    signatures.length > 1 ? 'grid-cols-2' : 'ms-auto w-1/2 grid-cols-1',
                  )}
                >
                  {signatures.map((x) => (
                    <div
                      key={x.role}
                      className="flex flex-col items-center gap-0.5 border-t border-current pt-1 text-center"
                      data-testid="routine-print-signature"
                    >
                      <span className="font-medium">{x.role}</span>
                      {x.name && <span>{x.name}</span>}
                      <span className="text-muted-foreground text-xs print:text-black">
                        {t('signature')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-muted-foreground text-right text-xs print:text-black">
                {t('printedOn', { date: formatDate(week.today, locale) })}
              </p>
            </div>
          ))}
        </article>
      )}
    </div>
  );
}

function PrintHeader({
  institute: i,
  title,
  children,
}: {
  institute: RoutineWeek['print']['institute'];
  title: string;
  children?: ReactNode;
}) {
  const locale = useLocale() as Locale;
  const logo = useAuthedImage(i.logoFileId ? '/institute/profile/logo' : null, i.logoFileId);
  const name = (locale === 'bn' ? (i.nameBn ?? i.nameEn) : (i.nameEn ?? i.nameBn)) ?? i.name;
  const address = locale === 'bn' ? (i.addressBn ?? i.addressEn) : (i.addressEn ?? i.addressBn);
  const contact = [address, i.phone ? formatBdPhone(i.phone) : null].filter(Boolean).join(' · ');
  return (
    <header className="flex flex-col items-center gap-1 text-center">
      <div className="flex items-center justify-center gap-3">
        {logo && (
          // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the logo
          <img src={logo} alt="" className="size-12 object-contain" />
        )}
        <div className="flex flex-col items-center">
          <p className="text-xl font-semibold" data-testid="routine-print-institute">
            {name}
          </p>
          {contact && <p className="text-muted-foreground text-xs print:text-black">{contact}</p>}
        </div>
      </div>
      <h1 className="text-lg font-semibold" data-testid="routine-print-title">
        {title}
      </h1>
      {children}
    </header>
  );
}

function ColumnHead({ column }: { column: RoutineColumn }) {
  const period = usePeriodWords();
  return (
    <>
      <span className="block font-semibold">
        {period.ordinal(column.ordinal, column.period.label)}
      </span>
      <span className="font-numeric block font-normal">
        {period.time(column.period.startTime, column.period.endTime)}
      </span>
    </>
  );
}

function PrintCell({ cell, kind }: { cell: RoutineCellView; kind: RoutineWeekKind }) {
  const locale = useLocale() as Locale;
  const sectionText = useSectionText();
  const subject = cell.subject
    ? displayName(cell.subject.nameBn, cell.subject.nameEn, locale)
    : cell.note;
  const teacher = cell.teacher ? personName(cell.teacher, locale) : null;
  const lines =
    kind === 'section'
      ? [teacher, cell.room?.name]
      : kind === 'room'
        ? [sectionText(cell.section), teacher]
        : kind === 'master'
          ? [teacher, cell.room?.name]
          : [sectionText(cell.section), cell.room?.name];
  return (
    <>
      <span className="block font-semibold">{subject}</span>
      {lines
        .filter((x): x is string => !!x)
        .map((x) => (
          <span key={x} className="block">
            {x}
          </span>
        ))}
      {cell.subject && cell.note && <span className="block italic">{cell.note}</span>}
    </>
  );
}

/** Days down, periods across (breaks as a narrow column). */
function WeekPrintTable({ week }: { week: RoutineWeek }) {
  const t = useTranslations('routine.print');
  const tCommon = useTranslations('routine.common');
  const { long } = useDayNames();
  const columns = routineColumns(week.periods);
  const slots = cellsBySlot(week.cells);
  return (
    <table
      className="routine-print-table w-full border-collapse text-xs"
      data-testid="routine-print-table"
    >
      <thead>
        <tr>
          <th scope="col" className="rp-day border px-1.5 py-1 text-start">
            {tCommon('day')}
          </th>
          {columns.map((c) => (
            <th
              key={c.period.id}
              scope="col"
              className={cn(
                'border px-1 py-1 text-start align-top',
                c.ordinal === null && 'rp-break bg-muted/60',
              )}
            >
              <ColumnHead column={c} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {week.days.map((d) => {
          const off = !week.workingDays.includes(d);
          return (
            <tr key={d}>
              <th scope="row" className="rp-day border px-1.5 py-1 text-start align-top">
                {long(d)}
                {off && <span className="block font-normal">{tCommon('offDay')}</span>}
              </th>
              {columns.map((c) => {
                const cells = slots.get(routineSlotKey(d, c.period.id)) ?? [];
                return (
                  <td
                    key={c.period.id}
                    className={cn(
                      'border px-1 py-1 align-top',
                      c.ordinal === null && 'rp-break bg-muted/60',
                    )}
                  >
                    {cells.map((cell) => (
                      <PrintCell key={cell.section.id} cell={cell} kind={week.kind} />
                    ))}
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
      {week.periods.length === 0 && (
        <tfoot>
          <tr>
            <td className="border px-2 py-3 text-center">{t('noPeriods')}</td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

/** One day of the master routine: sections down, periods across. */
function MasterDayTable({ week, day }: { week: RoutineWeek; day: number }) {
  const tCommon = useTranslations('routine.common');
  const sectionText = useSectionText();
  const columns = routineColumns(week.periods);
  const slots = cellsBySlot(week.cells.filter((c) => c.weekday === day));
  return (
    <table className="routine-print-table w-full border-collapse text-xs">
      <thead>
        <tr>
          <th scope="col" className="rp-day border px-1.5 py-1 text-start">
            {tCommon('sectionColumn')}
          </th>
          {columns.map((c) => (
            <th
              key={c.period.id}
              scope="col"
              className={cn(
                'border px-1 py-1 text-start align-top',
                c.ordinal === null && 'rp-break bg-muted/60',
              )}
            >
              <ColumnHead column={c} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {week.sections.map((s) => (
          <tr key={s.id}>
            <th scope="row" className="rp-day border px-1.5 py-1 text-start align-top">
              {sectionText(s)}
            </th>
            {columns.map((c) => {
              const cell = (slots.get(routineSlotKey(day, c.period.id)) ?? []).find(
                (x) => x.section.id === s.id,
              );
              return (
                <td
                  key={c.period.id}
                  className={cn(
                    'border px-1 py-1 align-top',
                    c.ordinal === null && 'rp-break bg-muted/60',
                  )}
                >
                  {cell && <PrintCell cell={cell} kind="master" />}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
