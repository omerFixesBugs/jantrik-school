import { formatCount, formatTaka, type PlatformPackageBand } from '@jantrik/shared';
import type { Locale } from '@/i18n/config';
import { bandRanges } from '@/lib/billing-choice';

/** A band's words: up to a count, from a count, between two, or any count. */
export type BandTextKey = 'bandAny' | 'bandUpTo' | 'bandFrom' | 'bandRange';

/**
 * A package's price bands, one line each (self-serve step 2c): the owner's /billing and the
 * sign-up form (/start, step 6b) share it, each with its own words.
 */
export function PackageBands({
  bands,
  locale,
  text,
}: {
  bands: readonly PlatformPackageBand[];
  locale: Locale;
  text: (key: BandTextKey, values: { from: string; to: string; price: string }) => string;
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {bandRanges(bands).map((b) => {
        const values = {
          from: b.from === null ? '' : formatCount(b.from, locale),
          to: b.to === null ? '' : formatCount(b.to, locale),
          price: formatTaka(b.pricePaisa, locale),
        };
        return (
          <li key={`${b.from}-${b.to}`}>
            {text(
              b.from === null && b.to === null
                ? 'bandAny'
                : b.from === null
                  ? 'bandUpTo'
                  : b.to === null
                    ? 'bandFrom'
                    : 'bandRange',
              values,
            )}
          </li>
        );
      })}
    </ul>
  );
}
