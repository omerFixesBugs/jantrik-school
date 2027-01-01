import { SIGNUP_TERMS_VERSION } from '@jantrik/shared';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Logo } from '@/components/brand';

// The Terms a sign-up accepts (self-serve step 6b, SS-6b.10): the version the form sends, and,
// until the owner approves the text (docs/legal, the owner's item 7), a line that says it is being
// finalised. The sign-up form opens it in a new tab, so the form keeps what was typed.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('signup.termsPage');
  return { title: t('title') };
}

export default async function TermsPage() {
  const t = await getTranslations('signup.termsPage');
  return (
    <main className="bg-canvas flex min-h-svh flex-1 flex-col">
      <div className="bg-linear-to-br from-hero-from to-hero-to text-hero-foreground px-4 py-3 lg:px-8">
        <Logo inverted />
      </div>
      <article
        className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 py-8"
        data-testid="terms"
      >
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground text-sm">
          {t('version', { version: SIGNUP_TERMS_VERSION })}
        </p>
        <p>{t('pending')}</p>
      </article>
    </main>
  );
}
