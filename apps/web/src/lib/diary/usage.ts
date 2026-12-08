// What the class diary (build program item 10b) adds to a setup row's usage: a section's or a
// subject's entries (`diary`), withdrawn ones too: they stay on record (HW-28).

/**
 * Whether only the class diary keeps it (a 409 IN_USE body's `usage`): then the screen says so,
 * instead of the usual text. Its entries are never deleted, so it is deactivated instead.
 */
export function usedByDiaryOnly(body: unknown): boolean {
  const usage = Object.entries(
    (body as { usage?: Record<string, number> } | null | undefined)?.usage ?? {},
  );
  return (
    usage.some(([key, n]) => key === 'diary' && n > 0) &&
    usage.every(([key, n]) => key === 'diary' || n === 0)
  );
}
