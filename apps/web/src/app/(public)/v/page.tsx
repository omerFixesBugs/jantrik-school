'use client';

import { normaliseVerifyCode } from '@jantrik/shared';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { VerifyFrame } from '@/components/verify/verify-kit';

/** /v: type the code printed under the QR (sprint 1 P9a, decision P9-R). */
export default function VerifyTypePage() {
  const t = useTranslations('documents.verify');
  const router = useRouter();
  const [code, setCode] = useState('');
  const [bad, setBad] = useState(false);
  const submit = () => {
    const text = normaliseVerifyCode(code);
    if (!text) {
      setBad(true);
      return;
    }
    router.push(`/v/${text}`);
  };
  return (
    <VerifyFrame>
      <p className="text-muted-foreground">{t('intro')}</p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="verify-code">{t('codeLabel')}</Label>
          <Input
            id="verify-code"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setBad(false);
            }}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-describedby="verify-code-hint"
            aria-invalid={bad || undefined}
            className="text-base tracking-wide"
          />
          <p id="verify-code-hint" className="text-muted-foreground text-sm">
            {t('codeHint')}
          </p>
          {bad && (
            <p role="alert" className="text-destructive text-sm" data-testid="verify-bad-code">
              {t('badCode')}
            </p>
          )}
        </div>
        <Button type="submit" disabled={!code.trim()} data-testid="verify-submit">
          {t('check')}
        </Button>
      </form>
    </VerifyFrame>
  );
}
