'use client';

import { FileSpreadsheetIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { onDemand, useOnDemand, whenIdle } from '@/lib/on-demand';
import { LoadProblem } from './load-problem';
import type { MarkImportProps } from './mark-import-panel';

// Marks from Excel (workload item 10, docs/exams.md → Marks from Excel): download this section's
// blank sheet, fill it in Excel, choose it again. The file is read here, on the phone or computer,
// and checked with the rules of typing; nothing changes until "Fill", and what it fills is a draft
// like typing, saved and submitted as usual.
//
// The sheet's first screen is the button alone. The panel (mark-import-panel.tsx) loads on its
// own (lib/on-demand.ts): when the sheet is idle, or when a pointer or focus reaches the button,
// so a tap later opens it at once, offline too. If it cannot load, a note with "Try again" shows
// and the sheet keeps working. The Excel code loads only when it is used.

const panel = onDemand(() => import('./mark-import-panel').then((m) => m.MarkImportPanel));

export function MarkImport(props: MarkImportProps) {
  const t = useTranslations('exams.marks');
  const [open, setOpen] = useState(false);
  // Once opened the panel stays mounted (hidden when closed), so it keeps its preview.
  const [opened, setOpened] = useState(false);
  const { state, value: Panel, load } = useOnDemand(panel);
  useEffect(() => whenIdle(panel.preload), []);
  return (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        aria-expanded={open}
        onPointerEnter={panel.preload}
        onFocus={panel.preload}
        onClick={() => {
          if (!open) load();
          setOpen(!open);
          setOpened(true);
        }}
        data-testid="marks-import-open"
      >
        <FileSpreadsheetIcon aria-hidden />
        {t('import.open')}
      </Button>
      {open && state === 'loading' && (
        <p
          role="status"
          className="text-muted-foreground text-sm"
          data-testid="marks-import-loading"
        >
          {t('onDemand.loading')}
        </p>
      )}
      {open && state === 'failed' && <LoadProblem onRetry={load} testId="marks-import-failed" />}
      {opened && Panel && <Panel {...props} open={open} onClose={() => setOpen(false)} />}
    </div>
  );
}
