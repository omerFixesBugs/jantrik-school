import { Prisma } from '@jantrik/db';
import { trxIdRace } from './payroll-payouts.service.js';

/** A unique violation as Prisma 7 with the pg adapter raises it (measured, review round 2 of #82). */
const unique = (index: string, table: string, model: string) =>
  new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed on the constraint: \`${index}\``,
    {
      code: 'P2002',
      clientVersion: 'test',
      meta: {
        driverAdapterError: {
          name: 'DriverAdapterError',
          cause: {
            originalCode: '23505',
            originalMessage: `duplicate key value violates unique constraint "${index}"`,
            kind: 'UniqueConstraintViolation',
            constraint: { index },
            table,
          },
        },
        modelName: model,
      },
    },
  );

describe('trxIdRace (a TrxID race settled by its unique index)', () => {
  it('is the payouts’ or the repayments’ TrxID index, named as the adapter names it', () => {
    expect(trxIdRace(unique('payroll_payouts_trxid', 'payroll_payouts', 'PayrollPayout'))).toBe(
      true,
    );
    expect(
      trxIdRace(
        unique(
          'payroll_advance_repayments_trxid',
          'payroll_advance_repayments',
          'PayrollAdvanceRepayment',
        ),
      ),
    ).toBe(true);
  });

  it('is never another unique index, another error or another code', () => {
    expect(
      trxIdRace(
        unique(
          'payroll_payouts_tenant_id_client_request_id_key',
          'payroll_payouts',
          'PayrollPayout',
        ),
      ),
    ).toBe(false);
    expect(trxIdRace(new Error('payroll_payouts_trxid'))).toBe(false);
    expect(
      trxIdRace(
        new Prisma.PrismaClientKnownRequestError('payroll_payouts_trxid', {
          code: 'P2003',
          clientVersion: 'test',
        }),
      ),
    ).toBe(false);
  });
});
