import type { ConfigService } from '@nestjs/config';
import type { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import type { Db } from '../tenancy/db.service.js';
import { PostgresFileStore } from './postgres-file-store.js';

// The full export reads every file through exportPage (docs/exit.md). RLS limits it to the
// context's institute; the query names the institute as well, as the export's other statements
// do (review round 1 of #58, nit 17).

describe('PostgresFileStore.exportPage', () => {
  it('names the context’s institute in its query, besides RLS', async () => {
    const calls: unknown[] = [];
    const db = {
      tx: {
        storedFile: {
          findMany: (args: unknown) => {
            calls.push(args);
            return Promise.resolve([]);
          },
        },
      },
    } as unknown as Db;
    const context = { requireTenantId: () => 'tenant-a' } as unknown as RequestContext;
    const store = new PostgresFileStore(db, context, {} as ConfigService<Env, true>);
    await store.exportPage(null, 50);
    await store.exportPage('file-9', 50);
    expect(calls).toEqual([
      expect.objectContaining({ where: { tenantId: 'tenant-a' }, take: 50 }),
      expect.objectContaining({ where: { tenantId: 'tenant-a', id: { gt: 'file-9' } } }),
    ]);
  });
});
