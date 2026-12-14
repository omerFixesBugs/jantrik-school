import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, createTenant } from './helpers.js';

// The diary's settings (diary item 11, DI-3a, docs/plans/diary-item-11.md): forced RLS on
// diary_settings in two institutes; one row per institute; the grants (only the switch, the time,
// the version and who changed it change; never deleted); the time's CHECK (HH:MM, 08:00 to
// 20:00, an hour before quiet hours). Runs as jantrik_app.

const DENIED = /permission denied/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

describe('diary settings RLS', () => {
  let app: PrismaClient;
  let a: string;
  let b: string;

  const inTenant = <T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, tenantId, fn);
  const add = (tenantId: string, eveningTime = '17:00', forTenant = tenantId) =>
    inTenant(tenantId, (tx) =>
      tx.diarySettings.create({ data: { tenantId: forTenant, eveningSms: true, eveningTime } }),
    );

  beforeAll(async () => {
    app = appClient();
    a = (await createTenant(app, { modules: ['DIARY'] })).id;
    b = (await createTenant(app, { modules: ['DIARY'] })).id;
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, changes and writes none of A's", async () => {
    const row = await add(a);
    expect(await app.diarySettings.findMany()).toEqual([]);
    await inTenant(b, async (tx) => {
      expect(await tx.diarySettings.findMany()).toEqual([]);
      expect(
        await tx.$executeRaw`UPDATE diary_settings SET evening_sms = false WHERE id = ${row.id}::uuid`,
      ).toBe(0);
    });
    await expect(add(b, '17:00', a)).rejects.toThrow(RLS);
    expect(
      (await inTenant(a, (tx) => tx.diarySettings.findUniqueOrThrow({ where: { id: row.id } })))
        .eveningSms,
    ).toBe(true);
  });

  it('one row per institute; only the switch, time, version and who change; never deleted', async () => {
    await expect(add(a)).rejects.toThrow(UNIQUE);
    const id = (await inTenant(a, (tx) => tx.diarySettings.findFirstOrThrow())).id;
    expect(
      await inTenant(
        a,
        (tx) =>
          tx.$executeRaw`UPDATE diary_settings SET evening_sms = false, evening_time = '19:15',
            version = version + 1, updated_at = now() WHERE id = ${id}::uuid`,
      ),
    ).toBe(1);
    for (const sql of [
      (tx: TenantTx) => tx.$executeRaw`DELETE FROM diary_settings WHERE id = ${id}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE diary_settings SET tenant_id = tenant_id WHERE id = ${id}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE diary_settings SET created_at = now() WHERE id = ${id}::uuid`,
    ]) {
      await expect(inTenant(a, sql)).rejects.toThrow(DENIED);
    }
  });

  it('the time: HH:MM from 08:00 to 20:00; the version from 1', async () => {
    for (const time of [
      '20:01',
      '20:59',
      '21:00',
      '07:59',
      '23:59',
      '00:00',
      '8:00',
      '17:60',
      '24:00',
      '',
    ]) {
      await expect(add(b, time)).rejects.toThrow(CHECK('diary_settings_evening_time'));
    }
    const ok = await add(b, '20:00');
    await expect(
      inTenant(
        b,
        (tx) => tx.$executeRaw`UPDATE diary_settings SET version = 0 WHERE id = ${ok.id}::uuid`,
      ),
    ).rejects.toThrow(CHECK('diary_settings_version'));
  });
});
