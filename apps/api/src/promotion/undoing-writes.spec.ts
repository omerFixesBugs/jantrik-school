import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Workload item e (docs/promotion.md → Undoing a run): the restrictive policy on
// promotion_run_students lets an applied row change only while its run is UNDOING, and a run is
// UNDOING only inside PromotionUndoService.undo's transaction, which ends it DRAFT (no other
// transaction ever sees UNDOING). Code that set UNDOING anywhere else would reopen applied rows.
// This scan keeps the API's and the db package's code (seeds, the exit export, the CLIs) from
// naming UNDOING anywhere but the undo service, and keeps every other write of a run's status a
// fixed DRAFT, APPLYING or APPLIED, so no status taken from a request can reach the column.
const REPO = path.resolve(import.meta.dirname, '../../../..');
const ROOTS = ['apps/api/src', 'packages/db/src'];
const THE_WRITER = 'apps/api/src/promotion/promotion-undo.service.ts';
const OTHER_STATUSES = ['DRAFT', 'APPLYING', 'APPLIED'];

/** The bracketed text that starts at `open` (balanced), or the rest of the code. */
function balanced(code: string, open: number): string {
  const opening = code[open]!;
  const closing = ({ '(': ')', '{': '}', '[': ']' } as Record<string, string>)[opening];
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === opening) depth++;
    else if (code[i] === closing && --depth === 0) return code.slice(open, i + 1);
  }
  return code.slice(open);
}

/** Whether `code` names the UNDOING status: quoted (Prisma data, raw SQL) or as an enum member. */
export function namesUndoing(code: string): boolean {
  return /(['"`])UNDOING\1|\.UNDOING\b/.test(code);
}

export interface RunStatusWrite {
  /** The statuses the write sets, when they are fixed literals. */
  statuses: string[];
  /** False when the write's data is not plain object literals or a status is not a literal. */
  fixed: boolean;
}

/** Every Prisma write of a promotion run in `code`, with the statuses it sets. */
export function runStatusWrites(code: string): RunStatusWrite[] {
  const writes: RunStatusWrite[] = [];
  for (const m of code.matchAll(
    /\.promotionRun\.(update|updateMany|upsert|create|createMany)\s*\(/g,
  )) {
    const args = balanced(code, m.index + m[0].length - 1);
    // The data a write sets (`create` and `update` for an upsert); `where` is only a filter.
    const parts: string[] = [];
    let fixed = true;
    for (const d of args.matchAll(/\b(data|create|update)\s*:\s*/g)) {
      const at = d.index + d[0].length;
      if (args[at] === '{' || args[at] === '[') parts.push(balanced(args, at));
      else fixed = false; // data from a variable: its status cannot be seen here
    }
    if (parts.length === 0) fixed = false;
    const data = parts.join('\n');
    if (data.includes('...')) fixed = false;
    const statuses = [...data.matchAll(/\bstatus\s*:\s*(['"`])(\w+)\1/g)].map((s) => s[2]!);
    // Every `status` key (shorthand included) must have a literal value.
    if ([...data.matchAll(/\bstatus\b\s*[:,}\n]/g)].length !== statuses.length) fixed = false;
    writes.push({ statuses, fixed });
  }
  return writes;
}

/** Whether `code` writes a run's status in raw SQL (none does; such a write needs a review). */
export function rawRunStatusWrite(code: string): boolean {
  const runs = String.raw`(?:"?public"?\.)?"?promotion_runs"?`;
  return (
    new RegExp(String.raw`\bUPDATE\s+${runs}\s[^\x60;]*\bstatus\b`, 'i').test(code) ||
    new RegExp(String.raw`\bINSERT\s+INTO\s+${runs}\s*\([^)]*\bstatus\b`, 'i').test(code)
  );
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    // The generated Prisma client lists every enum value; it writes nothing by itself.
    if (e.isDirectory()) return e.name === 'generated' ? [] : sources(full);
    return e.name.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(e.name) ? [full] : [];
  });
}

const files = ROOTS.flatMap((root) => sources(path.join(REPO, root))).map((full) => ({
  file: path.relative(REPO, full).replaceAll('\\', '/'),
  code: readFileSync(full, 'utf8'),
}));

describe('who sets a promotion run to UNDOING', () => {
  it(`only ${THE_WRITER} names the UNDOING status`, () => {
    expect(files.filter((f) => namesUndoing(f.code)).map((f) => f.file)).toEqual([THE_WRITER]);
  });

  it('the undo service sets it once, inside undo(), which also ends the run DRAFT', () => {
    const { code } = files.find((f) => f.file === THE_WRITER)!;
    expect(code.match(/(['"`])UNDOING\1/g)).toHaveLength(1);
    expect(runStatusWrites(code).filter((w) => w.statuses.includes('UNDOING'))).toHaveLength(1);
    const start = code.indexOf('  async undo(');
    const end = code.indexOf('\n  }\n', start);
    expect(start).toBeGreaterThan(-1);
    const undo = code.slice(start, end);
    expect(undo).toContain("status: 'UNDOING'");
    expect(undo).toContain("status: 'DRAFT'");
  });

  it('every other write of a run status is a fixed DRAFT, APPLYING or APPLIED', () => {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const { file, code } of files) {
      if (rawRunStatusWrite(code)) problems.push(`${file}: a raw SQL write of a run's status`);
      for (const write of runStatusWrites(code)) {
        if (!write.fixed) problems.push(`${file}: a run write whose status is not a fixed value`);
        for (const status of write.statuses) {
          seen.add(status);
          const allowed = file === THE_WRITER ? [...OTHER_STATUSES, 'UNDOING'] : OTHER_STATUSES;
          if (!allowed.includes(status)) problems.push(`${file}: sets a run ${status}`);
        }
      }
    }
    expect(problems).toEqual([]);
    // The scan sees the real writes: apply, finish, undo and its end.
    expect([...seen]).toEqual(expect.arrayContaining(['APPLYING', 'APPLIED', 'UNDOING', 'DRAFT']));
  });

  it('the scan finds what it looks for', () => {
    for (const sample of [
      "data: { status: 'UNDOING', appliedAt: null }",
      'data: { status: "UNDOING" }',
      'data: { status: PromotionRunStatus.UNDOING }',
      'data: { status: $Enums.PromotionRunStatus.UNDOING }',
      "UPDATE promotion_runs SET status = 'UNDOING' WHERE id = $1",
    ])
      expect(namesUndoing(sample), sample).toBe(true);
    for (const sample of [
      '// the run goes UNDOING (the one state in which applied rows may change)',
      "status: 'UNDONE'",
      'const undoing = true',
      'const STEP = UNDOING_STEP',
    ])
      expect(namesUndoing(sample), sample).toBe(false);

    const fixed = [
      "tx.promotionRun.update({ where: { id }, data: { status: 'APPLIED', appliedAt: new Date() } })",
      "tx.promotionRun.updateMany({ where: { id, status: 'APPLYING' }, data: { lastError: code } })",
      "tx.promotionRun.upsert({ where: { id }, create: { status: 'DRAFT' }, update: { note } })",
    ];
    expect(fixed.map((s) => runStatusWrites(s))).toEqual([
      [{ statuses: ['APPLIED'], fixed: true }],
      [{ statuses: [], fixed: true }],
      [{ statuses: ['DRAFT'], fixed: true }],
    ]);
    for (const sample of [
      'tx.promotionRun.update({ where: { id }, data: { status: dto.status } })',
      'tx.promotionRun.update({ where: { id }, data: { status, appliedAt: null } })',
      'tx.promotionRun.update({ where: { id }, data: input })',
      'tx.promotionRun.update({ where: { id }, data: { ...input, lastError: null } })',
      "tx.promotionRun.upsert({ where: { id }, create: { status: 'DRAFT' }, update: { status: s } })",
      'this.db.tx.promotionRun.update(args)',
    ])
      expect(runStatusWrites(sample), sample).toEqual([expect.objectContaining({ fixed: false })]);

    for (const sample of [
      'UPDATE promotion_runs SET status = $1 WHERE id = $2',
      'update "public"."promotion_runs" set last_error = null, status = $1',
      'INSERT INTO promotion_runs (id, tenant_id, status) VALUES ($1, $2, $3)',
    ])
      expect(rawRunStatusWrite(sample), sample).toBe(true);
    for (const sample of [
      'SELECT id FROM promotion_runs WHERE id = $1::uuid FOR UPDATE',
      'UPDATE promotion_runs SET last_error = $1 WHERE id = $2',
      'UPDATE promotion_run_students SET status = $1',
    ])
      expect(rawRunStatusWrite(sample), sample).toBe(false);
  });
});
