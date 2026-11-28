import type { TenantTx } from '../tenancy/context.js';
import type { DemoContext } from './demo-common.js';

const date = (iso: string) => new Date(`${iso}T00:00:00Z`);

/**
 * Alo's next session (sprint 1 P5, docs/promotion.md), made as the new-year wizard makes it: the
 * year after the current one, not current, with the current year's batches copied (same class,
 * name, shift and capacity). The HSC batch also gets its place in HSC 2nd year under the same
 * name, so HSC 1st year is ready for a promotion run: its annual exam is published (demo-exams),
 * the run's defaults come from those results and every row finds its target batch (S15). No run
 * is made: the owner starts it in Setup → "Promotion and the new year". The current year is
 * never switched.
 */
export async function seedAloNextYear(tx: TenantTx, ctx: DemoContext): Promise<{ yearId: string }> {
  const { tenantId } = ctx;
  const current = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const y = current.startDate.getUTCFullYear() + 1;
  const next = await tx.academicYear.create({
    data: {
      tenantId,
      name: String(y),
      startDate: date(`${y}-01-01`),
      endDate: date(`${y}-12-31`),
      isCurrent: false,
    },
  });

  // As SetupService.createYear copies sections: active ones of active classes.
  const sections = await tx.section.findMany({
    where: { academicYearId: current.id, isActive: true, classLevel: { isActive: true } },
    orderBy: { sortOrder: 'asc' },
    select: {
      classLevelId: true,
      branchId: true,
      shiftId: true,
      shift: { select: { isActive: true } },
      name: true,
      capacity: true,
      sortOrder: true,
    },
  });
  await tx.section.createMany({
    data: sections.map(({ shift, ...s }) => ({
      ...s,
      shiftId: shift?.isActive ? s.shiftId : null,
      tenantId,
      academicYearId: next.id,
    })),
  });

  // The HSC batch moves up into 2nd year under its own name: the run's target batch.
  const [hsc1, hsc2] = await Promise.all([
    tx.classLevel.findFirstOrThrow({ where: { code: 'HSC_1' } }),
    tx.classLevel.findFirstOrThrow({ where: { code: 'HSC_2' } }),
  ]);
  const batch = sections.find((s) => s.classLevelId === hsc1.id);
  if (!batch) throw new Error('Demo seed: Alo has no HSC 1st year batch to promote');
  await tx.section.create({
    data: {
      tenantId,
      academicYearId: next.id,
      classLevelId: hsc2.id,
      name: batch.name,
      capacity: batch.capacity,
      sortOrder: sections.length,
    },
  });
  return { yearId: next.id };
}
