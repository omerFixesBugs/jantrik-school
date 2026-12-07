import type { HifzKindTotals } from '@jantrik/shared';

/**
 * The monthly report's lokma figure, on its tile and in its table (HR-1, HR-7): "—" when none of
 * the lessons has it (all heard before lokma was counted: "not recorded" is never 0), the sum
 * over the rest starred when some have none ("৭*": the note says how many), else the sum.
 */
export function lokmaText(x: HifzKindTotals, f: (n: number) => string): string {
  if (x.lessons > 0 && x.lokmaNotRecorded === x.lessons) return '—';
  return x.lokmaNotRecorded > 0 ? `${f(x.lokma)}*` : f(x.lokma);
}
