import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant } from './helpers.js';

// Madrasa pack 1c (docs/calendar.md): calendar_settings, at most one row per institute, under
// forced RLS. The app inserts it on an admin's first save and updates only the settings' own
// columns, never deletes it; the Hijri adjustment is -1, 0 or +1 day. institute_types.show_hijri is
// the type's default (on for QAWMI), global data the app only reads.
describe('calendar settings (madrasa pack 1c)', () => {
  let app: PrismaClient;
  let a: string;
  let b: string;
  let c: string;

  beforeAll(async () => {
    app = appClient();
    a = (await createTenant(app)).id;
    b = (await createTenant(app)).id;
    c = (await createTenant(app)).id;
    await withTenant(app, a, (tx) =>
      tx.calendarSettings.create({ data: { tenantId: a, showHijri: true, hijriAdjustDays: 1 } }),
    );
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("another institute cannot read, change or write A's row", async () => {
    await withTenant(app, b, async (tx) => {
      expect(await tx.calendarSettings.findMany()).toEqual([]);
      expect((await tx.calendarSettings.updateMany({ data: { hijriAdjustDays: -1 } })).count).toBe(
        0,
      );
    });
    // A row for another institute (one with none yet, so only the policy can refuse it).
    await expect(
      withTenant(app, b, (tx) =>
        tx.calendarSettings.create({ data: { tenantId: c, showHijri: true } }),
      ),
    ).rejects.toThrow();
    expect(await withTenant(app, c, (tx) => tx.calendarSettings.findMany())).toEqual([]);
    // No context at all: no rows.
    expect(await app.calendarSettings.findMany()).toEqual([]);
    const row = await withTenant(app, a, (tx) => tx.calendarSettings.findFirstOrThrow());
    expect(row).toMatchObject({ tenantId: a, showHijri: true, hijriAdjustDays: 1 });
  });

  it('one row per institute', async () => {
    await expect(
      withTenant(app, a, (tx) =>
        tx.calendarSettings.create({ data: { tenantId: a, showHijri: false } }),
      ),
    ).rejects.toThrow();
  });

  it('never deleted by the app; only the settings columns can change', async () => {
    await expect(
      withTenant(app, a, (tx) => tx.$executeRaw`DELETE FROM calendar_settings`),
    ).rejects.toThrow(/permission denied/);
    for (const set of [`tenant_id = '${b}'`, 'id = gen_random_uuid()', 'created_at = now()']) {
      await expect(
        withTenant(app, a, (tx) => tx.$executeRawUnsafe(`UPDATE calendar_settings SET ${set}`)),
      ).rejects.toThrow(/permission denied/);
    }
    const changed = await withTenant(
      app,
      a,
      (tx) =>
        tx.$executeRaw`UPDATE calendar_settings
          SET show_hijri = false, hijri_adjust_days = 0, updated_by_id = NULL, updated_at = now()`,
    );
    expect(changed).toBe(1);
    await withTenant(app, a, (tx) =>
      tx.calendarSettings.update({
        where: { tenantId: a },
        data: { showHijri: true, hijriAdjustDays: 1 },
      }),
    );
  });

  it('the adjustment is -1, 0 or +1 day only, and the editor a real person', async () => {
    for (const hijriAdjustDays of [2, -2, 30]) {
      await expect(
        withTenant(app, b, (tx) =>
          tx.calendarSettings.create({ data: { tenantId: b, showHijri: true, hijriAdjustDays } }),
        ),
      ).rejects.toThrow(/calendar_settings_hijri_adjust_days/);
    }
    await expect(
      withTenant(app, b, (tx) =>
        tx.calendarSettings.create({
          data: {
            tenantId: b,
            showHijri: true,
            updatedById: '00000000-0000-7000-8000-000000000000',
          },
        }),
      ),
    ).rejects.toThrow();
    for (const hijriAdjustDays of [-1, 0]) {
      await withTenant(app, b, (tx) =>
        tx.calendarSettings.upsert({
          where: { tenantId: b },
          create: { tenantId: b, showHijri: true, hijriAdjustDays },
          update: { hijriAdjustDays },
        }),
      );
    }
    expect(await withTenant(app, b, (tx) => tx.calendarSettings.findFirstOrThrow())).toMatchObject({
      hijriAdjustDays: 0,
    });
  });

  it('QAWMI shows the Hijri date by default, the other types not; the app cannot change that', async () => {
    const types = await app.instituteType.findMany({ select: { key: true, showHijri: true } });
    const byKey = Object.fromEntries(types.map((t) => [t.key, t.showHijri]));
    expect(byKey).toMatchObject({
      QAWMI: true,
      NCTB_SCHOOL_BN: false,
      NCTB_SCHOOL_EN: false,
      COACHING: false,
    });
    await expect(app.$executeRaw`UPDATE institute_types SET show_hijri = true`).rejects.toThrow(
      /permission denied/,
    );
    // Provisioning writes no row: a new madrasa shows the Hijri date from its type (no backfill).
    const madrasa = await createTenant(app, { instituteTypeKey: 'QAWMI' });
    expect(await withTenant(app, madrasa.id, (tx) => tx.calendarSettings.findMany())).toEqual([]);
    const tenant = await withTenant(app, madrasa.id, (tx) =>
      tx.tenant.findFirstOrThrow({ select: { instituteType: { select: { showHijri: true } } } }),
    );
    expect(tenant.instituteType.showHijri).toBe(true);
  });
});
