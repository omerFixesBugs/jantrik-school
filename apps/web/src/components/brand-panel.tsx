'use client';

import { LanguagesIcon, ShieldCheckIcon, SmartphoneIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AlphabetChart, Logo } from '@/components/brand';

// The public pages' desktop panel: the sign-in page and the sign-up pages (/start, self-serve
// step 6b) show the same promise, in the login's words.

/** Desktop brand panel: the বর্ণমালা chart, the promise, three plain facts. */
export function BrandPanel() {
  const t = useTranslations('login');
  const points = [
    { icon: LanguagesIcon, text: t('pointLanguage') },
    { icon: SmartphoneIcon, text: t('pointPhone') },
    { icon: ShieldCheckIcon, text: t('pointPrivate') },
  ];
  return (
    <aside className="bg-linear-to-br from-hero-from to-hero-to text-hero-foreground relative hidden flex-col overflow-hidden p-12 lg:flex xl:p-16">
      <Logo inverted />
      <div className="relative z-10 mt-12 flex max-w-lg flex-col gap-5 xl:mt-16">
        <h2 className="font-heading text-4xl leading-tight">{t('brandHeadline')}</h2>
        <p className="text-hero-muted text-lg">{t('brandText')}</p>
        <ul className="mt-2 flex flex-col gap-3">
          {points.map(({ icon: Icon, text }) => (
            <li key={text} className="text-hero-muted flex items-center gap-3">
              <span className="bg-hero-foreground/10 flex size-9 items-center justify-center rounded-lg">
                <Icon aria-hidden className="size-4.5" />
              </span>
              {text}
            </li>
          ))}
        </ul>
      </div>
      {/* In the flow under the text (never over it): on a short screen the panel clips the chart. */}
      <AlphabetChart className="pointer-events-none -me-8 -mb-24 mt-auto w-[34rem] shrink-0 self-end pt-8" />
    </aside>
  );
}
