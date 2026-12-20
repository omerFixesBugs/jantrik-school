// The recycle bin (phase 2 item 7a, docs/recycle-bin.md): which tables each kind's snapshot holds,
// parents first (the order a restore writes them back). The API's adapters snapshot exactly these
// and the bin refuses a snapshot of any other list; `test/recycle-bin-rls.test.ts` fails when a
// foreign key that cascades or sets NULL from one of these tables comes from a table not in the
// kind's list (it would vanish, or lose its link, on a restore: P2-7a.2), and when a table here
// has a column the export leaves out (the bin is exported: X1).
//
// A deactivated student (STUDENT, the owner's decision of 20 Dec 2026) keeps no rows: the student
// row stays, deactivated, and the item holds only what the deactivation changed (the status before
// and the released rolls), so a restore undoes it and the purge removes only the item.

export const RECYCLE_BIN_TABLES = {
  QUESTION: ['questions'],
  QUESTION_PAPER: ['question_papers', 'question_paper_items', 'question_paper_sets'],
  ROUTINE_VERSION: ['routine_versions', 'routine_periods', 'routine_entries'],
  STUDENT: [],
} as const satisfies Record<string, readonly string[]>;

export type RecycleBinTableKind = keyof typeof RECYCLE_BIN_TABLES;

/** Every table a snapshot may hold. */
export type RecycleBinTable = (typeof RECYCLE_BIN_TABLES)[RecycleBinTableKind][number];

export const RECYCLE_BIN_TABLE_NAMES: ReadonlySet<string> = new Set(
  Object.values(RECYCLE_BIN_TABLES).flat(),
);
