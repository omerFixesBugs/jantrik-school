'use client';

import { A4_PAPER, formatCount, pageSize, type UiLocale } from '@jantrik/shared';
import { useTranslations } from 'next-intl';

// The ID card print page's printer check (sprint 1 P8). Its own file, apart from the print sheet,
// so the pages that print through the sheet (the exams' admit cards, P9b) need none of its texts.

const mm = (tenths: number) => `${tenths / 10}mm`;

/**
 * The printer check: a 100 mm ruler and a CR80 outline on one A4 page. Printed at 100 % they
 * measure exactly that; anything else means the print dialog is scaling ("Fit to page").
 */
export function TestPage({ locale, zoom }: { locale: UiLocale; zoom: number }) {
  const t = useTranslations('documents.print');
  const cr80 = pageSize('CR80', 'LANDSCAPE');
  return (
    <div className="doc-print print-area flex flex-col items-center" style={{ zoom }}>
      <section
        className="doc-page"
        data-testid="doc-test-page"
        data-page="doc-a4-p"
        style={{ width: mm(A4_PAPER.w), height: mm(A4_PAPER.h), position: 'relative' }}
      >
        <p style={{ position: 'absolute', left: '20mm', top: '20mm', width: '170mm' }}>
          {t('testPageText')}
        </p>
        <div style={{ position: 'absolute', left: '20mm', top: '50mm', width: '100mm' }}>
          <div style={{ borderTop: '0.3mm solid #000000', width: '100mm' }} />
          {Array.from({ length: 11 }, (_, i) => (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: `${i * 10}mm`,
                top: 0,
                height: i % 5 === 0 ? '5mm' : '3mm',
                borderLeft: '0.2mm solid #000000',
              }}
            >
              {i % 5 === 0 && (
                <span
                  style={{ position: 'absolute', top: '5.5mm', left: '-1.5mm', fontSize: '8pt' }}
                >
                  {formatCount(i * 10, locale)}
                </span>
              )}
            </div>
          ))}
          <p style={{ position: 'absolute', top: '11mm', fontSize: '9pt' }}>{t('ruler')}</p>
        </div>
        <div
          data-testid="doc-test-cr80"
          style={{
            position: 'absolute',
            left: '20mm',
            top: '80mm',
            width: mm(cr80.w),
            height: mm(cr80.h),
            border: '0.2mm solid #000000',
            boxSizing: 'border-box',
          }}
        >
          <p style={{ padding: '3mm', fontSize: '9pt' }}>{t('cr80Outline')}</p>
        </div>
      </section>
    </div>
  );
}
