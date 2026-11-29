import { cn } from '@/lib/utils';

/**
 * A class, kitab or band's optional Arabic name (madrasa pack 1a): its own isolated element,
 * right to left, in Noto Naskh Arabic (`:lang(ar)` in globals.css). Display only; nothing when
 * there is none.
 */
export function ArabicName({
  value,
  className,
}: {
  value: string | null | undefined;
  className?: string;
}) {
  if (!value) return null;
  return (
    <bdi
      lang="ar"
      dir="rtl"
      className={cn('text-muted-foreground ms-2 print:text-black', className)}
      data-testid="arabic-name"
    >
      {value}
    </bdi>
  );
}
