import type { AssessmentAggregation, AssessmentSchemeContent } from '@jantrik/shared';

type Named = { nameBn: string; nameEn: string };

/** One number a section's override changes from the subject's scheme (FA3b-1). */
export type SchemeChange =
  | { field: 'termWeight'; term: Named; from: number; to: number }
  | {
      field: 'weight' | 'fullMarks' | 'instances' | 'bestN';
      term: Named;
      part: Named;
      from: number | null;
      to: number | null;
    }
  | {
      field: 'aggregation';
      term: Named;
      part: Named;
      from: AssessmentAggregation;
      to: AssessmentAggregation;
    };

/**
 * What an override's copy changes, matched by the term and part keys, in the copy's order (only
 * the numbers can differ: `overrideFits`). A term or part the base lacks (an out-of-date copy)
 * is skipped: the screens say "out of date" instead.
 */
export function schemeChanges(
  base: AssessmentSchemeContent,
  copy: AssessmentSchemeContent,
): SchemeChange[] {
  const out: SchemeChange[] = [];
  for (const term of copy.terms) {
    const was = base.terms.find((x) => x.key === term.key);
    if (!was) continue;
    if (was.weight !== term.weight) {
      out.push({ field: 'termWeight', term, from: was.weight, to: term.weight });
    }
    for (const part of term.components) {
      const old = was.components.find((x) => x.key === part.key);
      if (!old) continue;
      for (const field of ['weight', 'fullMarks', 'instances'] as const) {
        if (old[field] !== part[field]) {
          out.push({ field, term, part, from: old[field], to: part[field] });
        }
      }
      if (old.aggregation !== part.aggregation) {
        out.push({
          field: 'aggregation',
          term,
          part,
          from: old.aggregation,
          to: part.aggregation,
        });
      }
      if (old.bestN !== part.bestN && part.aggregation === 'BEST_N') {
        out.push({ field: 'bestN', term, part, from: old.bestN, to: part.bestN });
      }
    }
  }
  return out;
}
