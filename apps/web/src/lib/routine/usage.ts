// What the class routine (build program item 9) adds to a setup row's usage: a section's or a
// subject's cells (`routine`), a shift's bell periods (`routinePeriods`), a year's versions
// (`routineVersions`), past versions' too.
const ROUTINE_USAGE = ['routine', 'routinePeriods', 'routineVersions'];

/**
 * Whether only the class routine keeps it (a 409 IN_USE body's `usage`): then the screen says so,
 * instead of the usual text that says to deactivate it.
 */
export function usedByRoutineOnly(body: unknown): boolean {
  const usage = Object.entries(
    (body as { usage?: Record<string, number> } | null | undefined)?.usage ?? {},
  );
  const counts = (routine: boolean) =>
    usage.filter(([key]) => ROUTINE_USAGE.includes(key) === routine).map(([, n]) => n);
  return counts(true).some((n) => n > 0) && counts(false).every((n) => n === 0);
}
