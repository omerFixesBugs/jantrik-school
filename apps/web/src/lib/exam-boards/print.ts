import {
  toAsciiDigits,
  type BoardCandidateView,
  type BoardPrintChoice,
  type BoardPrintKind,
} from '@jantrik/shared';

// Board registration's print links and the list's ordering (build program item 7,
// docs/plans/board-registration.md; BR-7, BR-12). Pure, for the list page and the print page.

export interface BoardPrintRequest {
  yearId: string;
  marhalaId: string;
  kind: BoardPrintKind;
  choice: BoardPrintChoice;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/exams/boards/print?year&marhala&kind=forms|list&pick=all|selected|range[&ids][&from&to]`. */
export function boardPrintHref(r: BoardPrintRequest): string {
  const q = new URLSearchParams({
    year: r.yearId,
    marhala: r.marhalaId,
    kind: r.kind.toLowerCase(),
    pick: r.choice.kind.toLowerCase(),
  });
  if (r.choice.kind === 'SELECTED') q.set('ids', r.choice.ids.join(','));
  if (r.choice.kind === 'RANGE') {
    q.set('from', String(r.choice.from));
    q.set('to', String(r.choice.to));
  }
  return `/exams/boards/print?${q}`;
}

/** A serial typed or linked (Bangla digits too); null when it is not a whole number ≥ 1. */
export function parseSerial(value: string | null | undefined): number | null {
  const text = toAsciiDigits(value ?? '').trim();
  if (!/^\d{1,4}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 ? n : null;
}

/** The print page's request from its link; null when the year or the marhala is missing. */
export function parseBoardPrint(params: URLSearchParams): BoardPrintRequest | null {
  const yearId = params.get('year') ?? '';
  const marhalaId = params.get('marhala') ?? '';
  if (!UUID.test(yearId) || !UUID.test(marhalaId)) return null;
  const kind: BoardPrintKind = params.get('kind') === 'list' ? 'LIST' : 'FORMS';
  const pick = params.get('pick');
  let choice: BoardPrintChoice = { kind: 'ALL' };
  if (pick === 'selected') {
    const ids = (params.get('ids') ?? '').split(',').filter((id) => UUID.test(id));
    choice = { kind: 'SELECTED', ids };
  } else if (pick === 'range') {
    const from = parseSerial(params.get('from'));
    const to = parseSerial(params.get('to'));
    if (from !== null && to !== null) choice = { kind: 'RANGE', from, to };
  }
  return { yearId, marhalaId, kind, choice };
}

const rollKey = (roll: string | null) => {
  const n = roll === null ? NaN : Number(roll);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
};

/**
 * "Number by class and roll" (BR-7): the candidates' ids by their class's order, section, roll and
 * student code; those not enrolled this year last, in their present order.
 */
export function orderByClassAndRoll(candidates: readonly BoardCandidateView[]): string[] {
  const placed = candidates.filter((c) => c.placement);
  const rest = candidates.filter((c) => !c.placement);
  placed.sort((a, b) => {
    const p = a.placement!;
    const q = b.placement!;
    return (
      p.classSortOrder - q.classSortOrder ||
      p.classLevelId.localeCompare(q.classLevelId) ||
      (p.sectionName ?? '').localeCompare(q.sectionName ?? '') ||
      rollKey(p.rollNo) - rollKey(q.rollNo) ||
      a.studentCode.localeCompare(b.studentCode)
    );
  });
  return [...placed, ...[...rest].sort((a, b) => a.serialNo - b.serialNo)].map((c) => c.id);
}
