'use client';

import {
  BROADCAST_TEMPLATE_KEYS,
  TEMPLATE_BLANKS,
  TEMPLATE_TEXT_MAX,
  fillTemplate,
  templateBlankOk,
  type BroadcastTemplateKey,
  type FilledTemplate,
  type TemplateLanguage,
  type TemplateValues,
} from '@jantrik/shared';
import { FileTextIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SelectField, TextField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';

// Ready texts for a holiday, an exam's start, the month's fees and a guardians' meeting (workload
// item 5, docs/notices.md → Templates). Pick one, fill its blanks, and its text goes into the
// notice form or the SMS composer, still editable; an SMS then takes the usual preview and cap.

export function TemplatePicker({
  mode,
  onUse,
}: {
  mode: 'sms' | 'notice';
  onUse: (filled: FilledTemplate) => void;
}) {
  const t = useTranslations('notices.templates');
  const locale = useLocale() as Locale;
  const [key, setKey] = useState<BroadcastTemplateKey | null>(null);
  const [lang, setLang] = useState<TemplateLanguage>(locale === 'en' ? 'en' : 'bn');
  const [values, setValues] = useState<TemplateValues>({});
  const filled = key ? fillTemplate(key, lang, values) : null;

  return (
    <div
      className="bg-muted/40 rounded-card flex flex-col gap-3 border p-3"
      data-testid="templates"
    >
      <div className="flex flex-col gap-1">
        <p className="font-medium">{t('title')}</p>
        <p className="text-muted-foreground text-sm">
          {t(mode === 'sms' ? 'smsHint' : 'noticeHint')}
        </p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('title')}>
        {BROADCAST_TEMPLATE_KEYS.map((k) => (
          <Button
            key={k}
            type="button"
            size="sm"
            variant={key === k ? 'default' : 'outline'}
            aria-pressed={key === k}
            onClick={() => {
              setKey(key === k ? null : k);
              setValues({});
            }}
            data-testid={`template-${k}`}
          >
            <FileTextIcon aria-hidden />
            {t(`keys.${k}`)}
          </Button>
        ))}
      </div>
      {key && (
        <div className="flex flex-col gap-3" data-testid="template-blanks">
          <div className="grid gap-3 sm:grid-cols-2">
            {TEMPLATE_BLANKS[key].map((spec) => {
              const value = values[spec.blank] ?? '';
              const bad = value.trim() !== '' && !templateBlankOk(spec, value);
              return (
                <TextField
                  key={spec.blank}
                  id={`template-${spec.blank}`}
                  label={t(`blanks.${spec.blank}`)}
                  value={value}
                  onChange={(v) => setValues((all) => ({ ...all, [spec.blank]: v }))}
                  type={spec.kind === 'text' ? 'text' : spec.kind}
                  maxLength={spec.kind === 'text' ? TEMPLATE_TEXT_MAX : undefined}
                  required={spec.required}
                  error={bad ? t('bad') : null}
                />
              );
            })}
            <SelectField
              id="template-language"
              label={t('language')}
              hint={mode === 'sms' ? t('languageHint') : undefined}
              value={lang}
              onChange={(v) => setLang(v as TemplateLanguage)}
              options={[
                { value: 'bn', label: 'বাংলা' },
                { value: 'en', label: 'English' },
              ]}
            />
          </div>
          {key === 'fee-due' && mode === 'sms' && (
            <p className="text-muted-foreground text-sm">{t('feeDueNote')}</p>
          )}
          {key === 'holiday' && values.to && values.from && values.to < values.from && (
            <p className="text-destructive text-sm">{t('endsBefore')}</p>
          )}
          {filled && (
            <p
              className="bg-card rounded-md border p-2 text-sm"
              lang={lang}
              data-testid="template-text"
            >
              {filled.body}
            </p>
          )}
          <Button
            type="button"
            className="self-start"
            disabled={!filled}
            onClick={() => {
              if (!filled) return;
              onUse(filled);
              setKey(null);
              setValues({});
            }}
            data-testid="template-use"
          >
            {t('use')}
          </Button>
        </div>
      )}
    </div>
  );
}
