'use client';

import { useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import { idPart } from '@/lib/documents/ids';

/** The guardian's child card: the way to ask for a TC or a testimonial. */
export function ChildDocumentsLine({ childId }: { childId: string }) {
  const t = useTranslations('guardian');
  return (
    <section
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3 sm:px-5"
      aria-label={t('documentsTitle')}
      data-testid="child-documents-line"
    >
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-semibold">{t('documentsTitle')}:</span> {t('documentsHint')}
      </p>
      <ButtonLink
        variant="outline"
        size="sm"
        className="min-h-11"
        href={`/children/${idPart(childId)}/documents`}
      >
        {t('documentsOpen')}
      </ButtonLink>
    </section>
  );
}
