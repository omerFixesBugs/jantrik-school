'use client';

import { FileSpreadsheetIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { MarkImportProps } from './mark-import-panel';

// Marks from Excel (workload item 10, docs/exams.md → Marks from Excel): download this section's
// blank sheet, fill it in Excel, choose it again. The file is read here, on the phone or computer,
// and checked with the rules of typing; nothing changes until "Fill", and what it fills is a draft
// like typing, saved and submitted as usual. The panel (mark-import-panel.tsx) loads on first
// open and the Excel code only when it is used: the sheet's first screen is the button alone.

const MarkImportPanel = dynamic(
  () => import('./mark-import-panel').then((m) => m.MarkImportPanel),
  { ssr: false },
);

export function MarkImport(props: MarkImportProps) {
  const t = useTranslations('exams.marks.import');
  const [open, setOpen] = useState(false);
  // Once opened the panel stays mounted (hidden when closed), so it keeps its preview.
  const [opened, setOpened] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setOpened(true);
        }}
        data-testid="marks-import-open"
      >
        <FileSpreadsheetIcon aria-hidden />
        {t('open')}
      </Button>
      {opened && <MarkImportPanel {...props} open={open} onClose={() => setOpen(false)} />}
    </div>
  );
}
