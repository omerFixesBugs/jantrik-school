'use client';

import { formatCount, type ExamComponentView } from '@jantrik/shared';
import { DownloadIcon, FileSpreadsheetIcon, UploadIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  IMPORT_MAX_ROWS,
  readImport,
  templateRows,
  type ImportPreview,
} from '@/lib/exams/mark-import';
import type { MarkDraftStudent } from '@/lib/exams/sheet-drafts';
import { displayName } from '@/lib/names';

// Marks from Excel (workload item 10, docs/exams.md → Marks from Excel): download this section's
// blank sheet, fill it in Excel, choose it again. The file is read here, on the phone or computer,
// and checked with the rules of typing; nothing changes until "Fill", and what it fills is a draft
// like typing, saved and submitted as usual. The Excel code loads only when it is used.

const SHOWN_PROBLEMS = 8;

export function MarkImport({
  fileName,
  roster,
  components,
  values,
  onFill,
}: {
  fileName: string;
  roster: readonly MarkDraftStudent[];
  components: readonly ExamComponentView[];
  values: Readonly<Record<string, string>>;
  onFill: (changes: Record<string, string>) => void;
}) {
  const t = useTranslations('exams.marks.import');
  const locale = useLocale() === 'en' ? 'en' : 'bn';
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [problem, setProblem] = useState<'unreadable' | 'tooLong' | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const f = (n: number) => formatCount(n, locale);
  const partName = (key: string) => {
    const c = components.find((x) => x.key === key);
    return c ? displayName(c.nameBn, c.nameEn, locale) : key;
  };

  const download = async () => {
    const { default: writeXlsxFile } = await import('write-excel-file/browser');
    const rows = templateRows(roster, components, values, locale).map((row) =>
      row.map((value) => (value === '' ? null : { value, type: String })),
    );
    await writeXlsxFile(rows, {
      columns: [{ width: 8 }, { width: 30 }, ...components.map(() => ({ width: 18 }))],
      stickyRowsCount: 1,
    }).toFile(`${fileName.replace(/[\\/:*?"<>|]+/g, '-')}.xlsx`);
  };

  const read = async (chosen: File) => {
    setBusy(true);
    setProblem(null);
    setPreview(null);
    try {
      const { readSheet } = await import('read-excel-file/browser');
      const rows = await readSheet(chosen);
      if (rows.length > IMPORT_MAX_ROWS + 1) setProblem('tooLong');
      else setPreview(readImport(rows, roster, components, values));
    } catch {
      setProblem('unreadable');
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };

  const changes = preview ? Object.keys(preview.changes).length : 0;
  const blocked = !preview || preview.invalid.length > 0 || changes === 0;

  return (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="marks-import-open"
      >
        <FileSpreadsheetIcon aria-hidden />
        {t('open')}
      </Button>
      {open && (
        <div
          className="bg-muted/40 rounded-card flex flex-col gap-3 border p-3"
          data-testid="marks-import"
        >
          <p className="text-muted-foreground text-sm">{t('hint')}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void download()}
              data-testid="marks-import-template"
            >
              <DownloadIcon aria-hidden />
              {t('template')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => file.current?.click()}
            >
              <UploadIcon aria-hidden />
              {busy ? t('reading') : t('choose')}
            </Button>
            <input
              ref={file}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="sr-only"
              tabIndex={-1}
              aria-label={t('choose')}
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                if (chosen) void read(chosen);
              }}
              data-testid="marks-import-file"
            />
          </div>
          {problem && (
            <Alert variant="destructive" data-testid="marks-import-problem">
              <AlertDescription>
                {problem === 'tooLong'
                  ? t('tooLong', { max: f(IMPORT_MAX_ROWS) })
                  : t('unreadable')}
              </AlertDescription>
            </Alert>
          )}
          {preview && (
            <div className="flex flex-col gap-2 text-sm" data-testid="marks-import-preview">
              <p data-testid="marks-import-summary">
                {t('summary', {
                  students: f(preview.matched),
                  cells: f(changes),
                  n: changes,
                })}
                {preview.replaced > 0 && ` ${t('replaced', { count: f(preview.replaced) })}`}
              </p>
              {preview.missingParts.length > 0 && (
                <p className="text-warning">
                  {t('missingParts', { parts: preview.missingParts.map(partName).join(', ') })}
                </p>
              )}
              {preview.unmatched.length > 0 && (
                <p className="text-warning" data-testid="marks-import-unmatched">
                  {t('unmatched', { rows: preview.unmatched.map(f).join(', ') })}
                </p>
              )}
              {preview.repeated.length > 0 && (
                <p className="text-warning">
                  {t('repeated', { rows: preview.repeated.map(f).join(', ') })}
                </p>
              )}
              {preview.invalid.length > 0 && (
                <div className="text-destructive" data-testid="marks-import-invalid">
                  <p className="font-medium">{t('invalidTitle')}</p>
                  <ul className="list-inside list-disc">
                    {preview.invalid.slice(0, SHOWN_PROBLEMS).map((x) => (
                      <li key={`${x.row}:${x.part}`}>
                        {t('invalidCell', {
                          row: f(x.row),
                          part: partName(x.part),
                          value: x.value,
                        })}
                      </li>
                    ))}
                  </ul>
                  {preview.invalid.length > SHOWN_PROBLEMS && (
                    <p>{t('more', { count: f(preview.invalid.length - SHOWN_PROBLEMS) })}</p>
                  )}
                </div>
              )}
              <Button
                type="button"
                className="self-start"
                disabled={blocked}
                onClick={() => {
                  if (!preview) return;
                  onFill(preview.changes);
                  toast.success(t('filled'));
                  setPreview(null);
                  setOpen(false);
                }}
                data-testid="marks-import-fill"
              >
                {t('fill', { cells: f(changes), n: changes })}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
