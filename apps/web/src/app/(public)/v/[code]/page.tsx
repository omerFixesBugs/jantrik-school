'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useVerification, VerifyFrame, VerifyResult } from '@/components/verify/verify-kit';

/** A path segment as typed; a broken percent escape is no code (answered as not found). */
function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

/** /v/<code>: what the QR opens (sprint 1 P9a). */
export default function VerifyCodePage() {
  const t = useTranslations('documents.verify');
  const { code } = useParams<{ code: string }>();
  const [state, retry] = useVerification(safeDecode(code ?? ''));
  return (
    <VerifyFrame>
      <VerifyResult state={state} onRetry={retry} />
      <Link
        href="/v"
        className="text-primary-ink inline-flex min-h-(--control-h) items-center self-start text-sm font-medium underline"
      >
        {t('another')}
      </Link>
    </VerifyFrame>
  );
}
