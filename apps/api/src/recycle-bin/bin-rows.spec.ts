import { HttpException } from '@nestjs/common';
import { Prisma, type TenantTx } from '@jantrik/db';
import { pgCode, restoreTable, type BinTable } from './bin-rows.js';

// The database's backstops of a restore (P2-7a.3; review round 1 of #168, S2): a write the
// adapters' own checks let through, refused by a unique key or a foreign key, is a 409 naming the
// table, never a 500. The errors are shaped as Prisma 7 with the pg adapter raises them (measured,
// payroll-payouts.service.spec.ts); recycle-bin.e2e-spec.ts raises the real ones.

/** A failed write as Prisma 7 with the pg adapter raises it. */
const failed = (prismaCode: string, pg: string | undefined) =>
  new Prisma.PrismaClientKnownRequestError('A write failed', {
    code: prismaCode,
    clientVersion: 'test',
    meta:
      pg === undefined
        ? {}
        : {
            driverAdapterError: {
              name: 'DriverAdapterError',
              cause: { originalCode: pg, originalMessage: 'the row (never shown)', kind: 'x' },
            },
          },
  });

const table: BinTable = {
  table: 'questions',
  columns: ['id', 'updated_at'],
  types: ['uuid', 'timestamp(3) with time zone'],
  rows: [{ id: '019b0000-0000-7000-8000-000000000001', updated_at: '2026-06-17T04:00:00.000Z' }],
};

/** A transaction whose catalog has the table as `table` says, and whose INSERT fails so. */
const txFailing = (error: unknown) =>
  ({
    $queryRaw: () =>
      Promise.resolve(table.columns.map((name, i) => ({ name, type: table.types[i] }))),
    $executeRaw: () => Promise.reject(error),
  }) as unknown as TenantTx;

const refusal = async (error: unknown) => {
  try {
    await restoreTable(txFailing(error), table);
  } catch (e) {
    return e instanceof HttpException ? [e.getStatus(), e.getResponse()] : e;
  }
  throw new Error('Not refused');
};

describe('pgCode', () => {
  it('is the database’s code from the adapter, whatever Prisma calls the error', () => {
    expect(pgCode(failed('P2002', '23505'))).toBe('23505');
    expect(pgCode(failed('P2010', '23503'))).toBe('23503');
    expect(pgCode(failed('P2004', '23514'))).toBe('23514');
  });

  it('without the adapter’s code: Prisma’s unique and foreign key errors, else none', () => {
    expect(pgCode(failed('P2002', undefined))).toBe('23505');
    expect(pgCode(failed('P2003', undefined))).toBe('23503');
    expect(pgCode(failed('P2025', undefined))).toBeNull();
    expect(pgCode(new Error('boom'))).toBeNull();
    expect(pgCode(null)).toBeNull();
  });
});

describe('restoreTable: the database refusing the write', () => {
  it('a unique key taken: 409 RESTORE_TAKEN naming the table', async () => {
    expect(await refusal(failed('P2002', '23505'))).toEqual([
      409,
      expect.objectContaining({ code: 'RESTORE_TAKEN', table: 'questions' }),
    ]);
  });

  it('a row it points at gone: 409 RESTORE_PARENT_GONE, the parent unnamed (null)', async () => {
    expect(await refusal(failed('P2003', '23503'))).toEqual([
      409,
      expect.objectContaining({ code: 'RESTORE_PARENT_GONE', table: 'questions', parent: null }),
    ]);
  });

  it('anything else is not the bin’s to explain: the error as it came', async () => {
    const check = failed('P2004', '23514');
    expect(await refusal(check)).toBe(check);
  });
});
