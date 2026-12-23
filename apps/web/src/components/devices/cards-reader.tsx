'use client';

import { formatIdentifier, type KioskCardFormat } from '@jantrik/shared';
import { CircleAlertIcon, CircleCheckIcon, InfoIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Field, SectionCard } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { checkReader, type ReaderCheck } from '@/lib/devices/cards';
import { cn } from '@/lib/utils';
import { useFormatWords } from './cards-kit';

/*
 * The Test reader box (P2-9.4): tap a card on the reader plugged into this computer, type the
 * number printed on it, and see whether the two agree as this institute reads numbers. When they
 * do, a CSV of printed numbers works; when they differ, those cards are added by tapping. Nothing
 * is sent to the server. Until the institute's format is known (null) the boxes wait, disabled:
 * a guess would compare the numbers the wrong way.
 */
export function ReaderTest({ format }: { format: KioskCardFormat | null }) {
  const t = useTranslations('devices.cards.reader');
  const formatWords = useFormatWords();
  const printedRef = useRef<HTMLInputElement>(null);
  const [tapped, setTapped] = useState('');
  const [printed, setPrinted] = useState('');
  const check: ReaderCheck = format ? checkReader(tapped, printed, format) : { kind: 'WAITING' };
  const words = format ? formatWords(format) : '';
  const text = (c: ReaderCheck): string => {
    switch (c.kind) {
      case 'WAITING':
        return t('waiting');
      case 'BAD_READ':
        return t('badRead', { format: words });
      case 'READ':
        return t('read', { number: formatIdentifier(c.read) });
      case 'BAD_PRINT':
        return t('badPrint', { format: words });
      case 'MATCH':
        return t('match', { number: formatIdentifier(c.read) });
      case 'DIFFERENT':
        return t('different', {
          read: formatIdentifier(c.read),
          printed: formatIdentifier(c.printed),
        });
    }
  };
  const good = check.kind === 'MATCH';
  const bad = check.kind === 'BAD_READ' || check.kind === 'BAD_PRINT' || check.kind === 'DIFFERENT';
  const Icon = good ? CircleCheckIcon : bad ? CircleAlertIcon : InfoIcon;
  return (
    <SectionCard id="cards-reader" title={t('title')} hint={t('hint')}>
      <div className="flex flex-col gap-3">
        <Field id="reader-tap" label={t('tap')}>
          <Input
            id="reader-tap"
            value={tapped}
            onChange={(e) => setTapped(e.target.value)}
            disabled={!format}
            onKeyDown={(e) => {
              // The reader presses Enter after the number: go on to the printed number.
              if (e.key !== 'Enter') return;
              e.preventDefault();
              printedRef.current?.focus();
            }}
            placeholder={t('tapPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            className="font-mono"
            maxLength={100}
            data-testid="reader-tap"
          />
        </Field>
        <Field id="reader-printed" label={t('printed')}>
          <Input
            ref={printedRef}
            id="reader-printed"
            value={printed}
            onChange={(e) => setPrinted(e.target.value)}
            disabled={!format}
            autoComplete="off"
            spellCheck={false}
            inputMode={format === 'DECIMAL' ? 'numeric' : 'text'}
            dir="ltr"
            className="font-mono"
            maxLength={100}
            data-testid="reader-printed"
          />
        </Field>
        <p
          aria-live="polite"
          className={cn(
            'flex items-start gap-2 text-sm',
            good
              ? 'text-success font-medium'
              : bad
                ? 'text-warning font-medium'
                : 'text-muted-foreground',
          )}
          data-testid="reader-result"
          data-result={check.kind}
        >
          <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {text(check)}
        </p>
        {(tapped || printed) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() => {
              setTapped('');
              setPrinted('');
            }}
          >
            {t('clear')}
          </Button>
        )}
      </div>
    </SectionCard>
  );
}
