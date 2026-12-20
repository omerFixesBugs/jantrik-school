import { Injectable, NotFoundException } from '@nestjs/common';
import { copyDefaultChart, type Prisma } from '@jantrik/db';
import {
  SYSTEM_ACCOUNTS,
  cashFlowClassAllowed,
  checkVoucher,
  dateFromDb,
  dateToDb,
  fundTransferLines,
  openingLines,
  todayAt,
  voucherNumber,
  voucherTotals,
  type AccountFundView,
  type AccountGroupView,
  type AccountRef,
  type AccountRule,
  type AccountsSettingsView,
  type AccountsSetup,
  type AccountView,
  type createAccountFundSchema,
  type createAccountGroupSchema,
  type createAccountSchema,
  type createFundTransferSchema,
  type createVoucherSchema,
  type IsoDate,
  type LineDraft,
  type openingBalancesSchema,
  type Role,
  type updateAccountFundSchema,
  type updateAccountGroupSchema,
  type updateAccountSchema,
  type updateAccountsSettingsSchema,
  type VoucherPurpose,
  type VoucherSummary,
  type VouchersPage,
  type VoucherType,
  type VoucherView,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

type VoucherInput = z.output<typeof createVoucherSchema>;
type TransferInput = z.output<typeof createFundTransferSchema>;
type OpeningInput = z.output<typeof openingBalancesSchema>;
type SettingsInput = z.output<typeof updateAccountsSettingsSchema>;
type AccountInput = z.output<typeof createAccountSchema>;
type UpdateAccountInput = z.output<typeof updateAccountSchema>;
type GroupInput = z.output<typeof createAccountGroupSchema>;
type UpdateGroupInput = z.output<typeof updateAccountGroupSchema>;
type FundInput = z.output<typeof createAccountFundSchema>;
type UpdateFundInput = z.output<typeof updateAccountFundSchema>;
type FundRow = Prisma.AccountFundGetPayload<object>;
type AccountRow = Prisma.AccountGetPayload<object>;

/** A line to write: the shared draft plus an optional note. */
export type LineToWrite = LineDraft & { note?: string | null };

/** What `writeVoucher` writes: a manual voucher, a fund transfer, the opening journal, a posting. */
export interface VoucherToWrite {
  type: VoucherType;
  purpose: VoucherPurpose;
  date: IsoDate;
  narration: string;
  lines: LineToWrite[];
  clientRequestId: string;
  /** null for a voucher posted from fees or donations (3b). */
  createdById: string | null;
  sourceKey?: string | null;
  reversesId?: string | null;
}

export const accountRef = (a: AccountRow | AccountRef): AccountRef => ({
  id: a.id,
  code: a.code,
  nameBn: a.nameBn,
  nameEn: a.nameEn,
  kind: a.kind,
  book: a.book,
});

const fundRef = (f: FundRow) => ({ id: f.id, nameBn: f.nameBn, nameEn: f.nameEn });

/**
 * What a write does to the money: each fund it touches → the change of its money (cash and bank
 * lines), each account it touches → the change of its balance if it is a cash or bank account (0
 * otherwise; whether it may go below zero is read under the locks). `sign` −1 for a void (it
 * takes back what the voucher did).
 */
interface Effects {
  funds: Map<string, number>;
  accounts: Map<string, number>;
}

function effectsOf(
  lines: readonly {
    accountId: string;
    fundId: string;
    side: 'DEBIT' | 'CREDIT';
    amountPaisa: number;
  }[],
  books: ReadonlyMap<string, { book: AccountRow['book'] }>,
  sign: 1 | -1,
): Effects {
  const funds = new Map<string, number>();
  const accounts = new Map<string, number>();
  for (const l of lines) {
    const signed = sign * (l.side === 'DEBIT' ? l.amountPaisa : -l.amountPaisa);
    const book = books.get(l.accountId)?.book ?? null;
    funds.set(l.fundId, (funds.get(l.fundId) ?? 0) + (book ? signed : 0));
    accounts.set(l.accountId, (accounts.get(l.accountId) ?? 0) + (book ? signed : 0));
  }
  return { funds, accounts };
}

/**
 * Writes in one transaction (the opening journal's replacement, a posting's two vouchers): their
 * changes added.
 */
function combined(...writes: Effects[]): Effects {
  const add = (pick: (e: Effects) => Map<string, number>) => {
    const out = new Map<string, number>();
    for (const e of writes) {
      for (const [id, change] of pick(e)) out.set(id, (out.get(id) ?? 0) + change);
    }
    return out;
  };
  return { funds: add((e) => e.funds), accounts: add((e) => e.accounts) };
}

/**
 * The counters' order when one transaction takes more than one (a posting's payment and its
 * gateway charge, review round 2 of #80): one order everywhere, so two never wait on each other.
 */
const COUNTER_ORDER: Record<VoucherType, number> = {
  CONTRA: 0,
  JOURNAL: 1,
  PAYMENT: 2,
  RECEIPT: 3,
};

const mismatch = () =>
  apiError(422, 'IDEMPOTENCY_MISMATCH', 'This request id was used for another voucher');

/**
 * The books (build program item 3, docs/accounts.md): settings, the chart, funds, vouchers with
 * gap-free numbers per type and year, fund transfers, the opening journal and voids. Money is never
 * edited or deleted.
 *
 * The database enforces the rules itself (migration 20261206220100_accounts: each fund balances,
 * the type's rule, no fund below zero at commit, the books' start and the lock date, numbers from
 * the counter, void once); this service checks the same first, under the same locks, so a person
 * gets a clear code instead of the triggers' 500.
 *
 * Locks, always in this order (review rounds 1 and 2: one order everywhere, so no deadlock): the
 * request id's advisory lock; every fund the write touches in ascending id order, then every
 * account it touches in ascending id order, written (`updated_at = updated_at`) where the write
 * lowers the fund's money or a cash or bank account's balance and FOR SHARE otherwise (the line
 * and void guards take the same share locks, the commit-time check the same write locks: already
 * held); then the voucher counter row (the upsert) and the voucher's row (inserted, or updated
 * by a void); vouchers written together (`writeVouchers`, a posting's payment and its charge,
 * review round 2 of #80) take every row lock of all of them before any counter, then each one's
 * counter and row in type order (CONTRA, JOURNAL, PAYMENT, RECEIPT). The settings row is read
 * FOR SHARE wherever a guard reads it (the insert and void guards: the lock date and the start):
 * only share locks, so its place does not matter.
 */
@Injectable()
export class AccountsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly access: TenantAccessService,
    private readonly clock: Clock,
  ) {}

  /** Today in the institute's timezone ("never in the future"). */
  async today(): Promise<{ today: IsoDate; timezone: string }> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return { today: todayAt(t.timezone, this.clock.now()), timezone: t.timezone };
  }

  private me(): string {
    return this.context.requirePrincipal().userId;
  }

  private async roles(): Promise<Role[]> {
    const me = this.context.requirePrincipal();
    return this.access.getRoles(me.tenantId!, me.userId);
  }

  async settings(): Promise<AccountsSettingsView | null> {
    const s = await this.db.tx.accountsSettings.findFirst();
    return s
      ? {
          booksStartDate: dateFromDb(s.booksStartDate),
          lockDate: s.lockDate ? dateFromDb(s.lockDate) : null,
          financialYearStartMonth: s.financialYearStartMonth,
          updatedAt: s.updatedAt.toISOString(),
        }
      : null;
  }

  /** The books' settings, or 409 NOT_STARTED. */
  async requireStarted(): Promise<AccountsSettingsView> {
    const s = await this.settings();
    if (!s) throw apiError(409, 'NOT_STARTED', 'The books have not been started');
    return s;
  }

  // ─────────────────────────── Setup ───────────────────────────

  private async fundViews(): Promise<AccountFundView[]> {
    const tx = this.db.tx;
    const [funds, money, links] = await Promise.all([
      tx.accountFund.findMany({
        orderBy: [{ isGeneral: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
      }),
      tx.$queryRaw<{ id: string; money: bigint }[]>`
        SELECT f.id::text AS id, public.account_fund_money(f.id) AS money FROM public.account_funds f`,
      tx.accountsPostingMap.findMany({
        where: { kind: 'DONATION_FUND' },
        select: { fundId: true },
      }),
    ]);
    const byId = new Map(money.map((m) => [m.id, Number(m.money)]));
    const linked = new Set(links.map((l) => l.fundId));
    return funds.map((f) => ({
      ...fundRef(f),
      isGeneral: f.isGeneral,
      restricted: f.restricted,
      isActive: f.isActive,
      sortOrder: f.sortOrder,
      paysSalaries: f.paysSalaries,
      donationLinked: linked.has(f.id),
      moneyPaisa: byId.get(f.id) ?? 0,
    }));
  }

  async funds(): Promise<AccountFundView[]> {
    return this.fundViews();
  }

  async setup(): Promise<AccountsSetup> {
    const tx = this.db.tx;
    const [{ today }, settings, groups, accounts, used, funds, opening] = await Promise.all([
      this.today(),
      this.settings(),
      tx.accountGroup.findMany({ orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }] }),
      tx.account.findMany({ orderBy: { code: 'asc' } }),
      tx.$queryRaw<
        { id: string }[]
      >`SELECT DISTINCT account_id::text AS id FROM public.voucher_lines`,
      this.fundViews(),
      tx.voucher.findFirst({
        where: { purpose: 'OPENING', status: 'ACTIVE' },
        select: { id: true },
      }),
    ]);
    const usedIds = new Set(used.map((u) => u.id));
    return {
      today,
      settings,
      groups: groups.map((g): AccountGroupView => ({
        id: g.id,
        nameBn: g.nameBn,
        nameEn: g.nameEn,
        kind: g.kind,
        sortOrder: g.sortOrder,
        systemKey: g.systemKey,
      })),
      accounts: accounts.map((a): AccountView => ({
        ...accountRef(a),
        groupId: a.groupId,
        systemKey: a.systemKey,
        isActive: a.isActive,
        allowOverdraft: a.allowOverdraft,
        cashFlowClass: a.cashFlowClass,
        used: usedIds.has(a.id),
        updatedAt: a.updatedAt.toISOString(),
      })),
      funds,
      openingVoucherId: opening?.id ?? null,
    };
  }

  /**
   * Start the books on a day (OWNER/ADMIN): copies the default chart and the General fund when
   * missing (an institute made before item 3), then writes the settings. Once only.
   */
  async start(booksStartDate: IsoDate): Promise<AccountsSetup> {
    const tx = this.db.tx;
    // One start at a time: the settings row is unique per institute, so a second waits and fails.
    if (await this.settings())
      throw apiError(409, 'ALREADY_STARTED', 'The books are already started');
    const { today } = await this.today();
    if (booksStartDate > today)
      throw apiError(422, 'FUTURE_DATE', 'The books cannot start after today');
    const tenantId = this.context.requireTenantId();
    const made = await copyDefaultChart(tx, tenantId);
    const row = await tx.accountsSettings.create({
      data: { tenantId, booksStartDate: dateToDb(booksStartDate), updatedById: this.me() },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'accounts_settings',
      entityId: row.id,
      action: 'CREATE',
      newValues: { booksStartDate, chartRowsCopied: made },
    });
    return this.setup();
  }

  /**
   * The books' start (OWNER/ADMIN, only while no voucher is live), the lock date (the OWNER only;
   * at least the start, at most yesterday, AC-7; null removes it) and the financial year's start
   * month (OWNER/ADMIN, 1–12; phase 2 item 7c, the owner's decisions of 20 Dec 2026). With the
   * `updatedAt` the settings showed (always with the month), #175's version check: the row is
   * locked first, then read, and a copy someone changed meanwhile answers 409 STALE instead of
   * undoing that change. Only the fields that differ are written and audited, and `updated_at`
   * moves on with each write; a request that changes nothing writes nothing.
   */
  async updateSettings(input: SettingsInput): Promise<AccountsSetup> {
    const tx = this.db.tx;
    if (input.updatedAt !== undefined) {
      // FOR NO KEY UPDATE, as the write itself takes: a voucher's guard reads the row FOR SHARE.
      await tx.$queryRaw`SELECT id::text AS id FROM public.accounts_settings FOR NO KEY UPDATE`;
    }
    const current = await tx.accountsSettings.findFirst();
    if (!current) throw apiError(409, 'NOT_STARTED', 'The books have not been started');
    if (
      input.updatedAt !== undefined &&
      current.updatedAt.getTime() !== new Date(input.updatedAt).getTime()
    ) {
      throw apiError(409, 'STALE', 'Someone changed the settings meanwhile: reload and try again');
    }
    const { today } = await this.today();
    const before = {
      booksStartDate: dateFromDb(current.booksStartDate),
      lockDate: current.lockDate ? dateFromDb(current.lockDate) : null,
      financialYearStartMonth: current.financialYearStartMonth,
    };
    const next: typeof before = {
      booksStartDate: input.booksStartDate ?? before.booksStartDate,
      lockDate: input.lockDate === undefined ? before.lockDate : input.lockDate,
      financialYearStartMonth: input.financialYearStartMonth ?? before.financialYearStartMonth,
    };
    if (input.lockDate !== undefined && next.lockDate !== before.lockDate) {
      if (!(await this.roles()).includes('OWNER')) {
        throw apiError(403, 'OWNER_ONLY', 'Only the owner sets the lock date');
      }
    }
    if (next.booksStartDate !== before.booksStartDate) {
      if (next.booksStartDate > today) {
        throw apiError(422, 'FUTURE_DATE', 'The books cannot start after today');
      }
      const live = await tx.voucher.count({ where: { status: 'ACTIVE' } });
      if (live > 0) {
        throw apiError(409, 'START_FIXED', 'The start moves only while no voucher is live');
      }
    }
    if (next.lockDate !== null && (next.lockDate < next.booksStartDate || next.lockDate >= today)) {
      throw apiError(422, 'LOCK_DATE_RANGE', 'The lock date is from the books’ start to yesterday');
    }
    const changed = (Object.keys(next) as (keyof typeof before)[]).filter(
      (key) => next[key] !== before[key],
    );
    if (changed.length === 0) return this.setup();
    const pick = (from: typeof before) =>
      Object.fromEntries(changed.map((key) => [key, from[key]])) as Partial<typeof before>;
    await tx.accountsSettings.update({
      where: { id: current.id },
      data: {
        ...(changed.includes('booksStartDate')
          ? { booksStartDate: dateToDb(next.booksStartDate) }
          : {}),
        ...(changed.includes('lockDate')
          ? { lockDate: next.lockDate ? dateToDb(next.lockDate) : null }
          : {}),
        ...(changed.includes('financialYearStartMonth')
          ? { financialYearStartMonth: next.financialYearStartMonth }
          : {}),
        updatedById: this.me(),
        // Always later than the copy it replaces (the version an edit compares).
        updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)),
      },
    });
    await this.audit.record({
      entity: 'accounts_settings',
      entityId: current.id,
      action: 'UPDATE',
      oldValues: pick(before),
      newValues: pick(next),
    });
    return this.setup();
  }

  // ─────────────────────────── The chart ───────────────────────────

  private async groupOfKind(groupId: string | null | undefined, kind: AccountRow['kind']) {
    if (!groupId) return null;
    const group = await this.db.tx.accountGroup.findUnique({ where: { id: groupId } });
    if (!group) throw new NotFoundException('Group not found');
    if (group.kind !== kind) {
      throw apiError(422, 'GROUP_KIND', 'An account’s group is of its own kind');
    }
    return group.id;
  }

  private async assertCodeFree(code: string, exceptId: string | null): Promise<void> {
    const taken = await this.db.tx.account.findFirst({
      where: { code, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (taken) throw apiError(409, 'CODE_TAKEN', 'Another account has this code');
  }

  async createAccount(input: AccountInput): Promise<AccountsSetup> {
    await this.assertCodeFree(input.code, null);
    const groupId = await this.groupOfKind(input.groupId, input.kind);
    const row = await this.db.tx.account.create({
      data: {
        tenantId: this.context.requireTenantId(),
        code: input.code,
        nameBn: input.nameBn,
        nameEn: input.nameEn ?? null,
        kind: input.kind,
        groupId,
        book: input.book ?? null,
      },
    });
    await this.audit.record({
      entity: 'account',
      entityId: row.id,
      action: 'CREATE',
      newValues: { code: row.code, nameBn: row.nameBn, kind: row.kind, book: row.book, groupId },
    });
    return this.setup();
  }

  /**
   * An account's edit, from the copy the chart showed (its `updatedAt`; review of #170). The
   * account is locked first, then read: two edits of it queue, and one from a copy another
   * person changed meanwhile answers 409 STALE instead of undoing that change. FOR NO KEY UPDATE
   * (as the write itself takes): a voucher writing into it holds it FOR SHARE until its commit,
   * while a voucher line's foreign key check (KEY SHARE) still passes. Only the fields that differ
   * are written and audited, and `updated_at` always moves on.
   */
  async updateAccount(id: string, input: UpdateAccountInput): Promise<AccountsSetup> {
    const tx = this.db.tx;
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM public.accounts WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (locked.length === 0) throw new NotFoundException('Account not found');
    const account = await tx.account.findUniqueOrThrow({ where: { id } });
    if (account.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this account meanwhile: reload and try again');
    }
    if (input.code !== undefined) await this.assertCodeFree(input.code, id);
    const groupId =
      input.groupId === undefined
        ? account.groupId
        : await this.groupOfKind(input.groupId, account.kind);
    if (
      input.isActive === false &&
      (account.systemKey === SYSTEM_ACCOUNTS.openingBalance ||
        account.systemKey === SYSTEM_ACCOUNTS.fundTransfers)
    ) {
      throw apiError(422, 'SYSTEM_ACCOUNT', 'The books need this account');
    }
    const closing = input.isActive === false && account.isActive;
    const balanceSheet = account.kind !== 'INCOME' && account.kind !== 'EXPENSE';
    const overdraftOff = input.allowOverdraft === false && account.allowOverdraft;
    // Only a bank account: never cash in hand, mobile money or an account with no book (AC-27).
    if (
      input.allowOverdraft === true &&
      (account.book !== 'BANK' || account.systemKey === 'MOBILE')
    ) {
      throw apiError(422, 'OVERDRAFT_BANK_ONLY', 'Only a bank account may be allowed an overdraft');
    }
    // The cash flow's class (phase 2 item 7c): never on a cash or bank account, the opening
    // balance or the fund transfers account (the database's accounts_cash_flow_class); null is
    // the default rule and always allowed.
    if (input.cashFlowClass && !cashFlowClassAllowed(account)) {
      throw apiError(
        422,
        'CASH_FLOW_CLASS',
        'A cash or bank account, the opening balance and fund transfers take no cash flow class',
      );
    }
    // Its money is read under the lock taken above.
    if (closing && balanceSheet) {
      // An asset, liability or equity account closes only at 0 (review round 2: a closed one's
      // vouchers are not voided, so its balance would be stranded); income and expense close.
      const [row] = await tx.$queryRaw<{ balance: bigint }[]>`
        SELECT public.account_balance(${id}::uuid) AS balance`;
      const balance = Number(row!.balance);
      if (balance !== 0) {
        throw apiError(
          422,
          'ACCOUNT_NOT_EMPTY',
          'An asset, liability or equity account closes only at a balance of 0',
          { balancePaisa: Math.abs(balance), side: balance > 0 ? 'DEBIT' : 'CREDIT' },
        );
      }
    }
    if (overdraftOff) {
      // Taken back only while the account is at zero or more on every day.
      const [low] = await tx.$queryRaw<{ day: string; money: bigint }[]>`
        SELECT low_day::text AS day, low_money AS money
        FROM public.account_book_low(${id}::uuid, '-infinity'::date)`;
      if (Number(low!.money) < 0) {
        throw apiError(409, 'ACCOUNT_OVERDRAWN', 'The account is below zero on a day', {
          balancePaisa: Number(low!.money),
          onDate: low!.day,
        });
      }
    }
    const before = {
      code: account.code,
      nameBn: account.nameBn,
      nameEn: account.nameEn,
      groupId: account.groupId,
      isActive: account.isActive,
      allowOverdraft: account.allowOverdraft,
      cashFlowClass: account.cashFlowClass,
    };
    const after: typeof before = {
      code: input.code ?? account.code,
      nameBn: input.nameBn ?? account.nameBn,
      nameEn: input.nameEn === undefined ? account.nameEn : input.nameEn,
      groupId,
      isActive: input.isActive ?? account.isActive,
      allowOverdraft: input.allowOverdraft ?? account.allowOverdraft,
      cashFlowClass:
        input.cashFlowClass === undefined ? account.cashFlowClass : input.cashFlowClass,
    };
    const data: Partial<typeof before> = {};
    const old: Partial<typeof before> = {};
    for (const key of Object.keys(after) as (keyof typeof before)[]) {
      if (after[key] === before[key]) continue;
      Object.assign(data, { [key]: after[key] });
      Object.assign(old, { [key]: before[key] });
    }
    if (Object.keys(data).length === 0) return this.setup();
    // Always later than the copy it replaces (the version an edit compares), even if two servers'
    // clocks differ by a moment.
    const updatedAt = new Date(Math.max(Date.now(), account.updatedAt.getTime() + 1));
    await tx.account.update({ where: { id }, data: { ...data, updatedAt } });
    await this.audit.record({
      entity: 'account',
      entityId: id,
      action: 'UPDATE',
      oldValues: old,
      newValues: data,
    });
    return this.setup();
  }

  /** An unused account of the institute's own is deleted; a used one is deactivated instead. */
  async deleteAccount(id: string): Promise<AccountsSetup> {
    const tx = this.db.tx;
    const account = await tx.account.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('Account not found');
    if (account.systemKey)
      throw apiError(422, 'SYSTEM_ACCOUNT', 'A default account is never deleted');
    if (await tx.voucherLine.findFirst({ where: { accountId: id }, select: { id: true } })) {
      throw apiError(409, 'IN_USE', 'A used account is deactivated, never deleted');
    }
    await tx.account.delete({ where: { id } });
    await this.audit.record({
      entity: 'account',
      entityId: id,
      action: 'DELETE',
      oldValues: { code: account.code, nameBn: account.nameBn, kind: account.kind },
    });
    return this.setup();
  }

  async createGroup(input: GroupInput): Promise<AccountsSetup> {
    const row = await this.db.tx.accountGroup.create({
      data: {
        tenantId: this.context.requireTenantId(),
        nameBn: input.nameBn,
        nameEn: input.nameEn ?? null,
        kind: input.kind,
        sortOrder: input.sortOrder,
      },
    });
    await this.audit.record({
      entity: 'account_group',
      entityId: row.id,
      action: 'CREATE',
      newValues: { nameBn: row.nameBn, kind: row.kind },
    });
    return this.setup();
  }

  async updateGroup(id: string, input: UpdateGroupInput): Promise<AccountsSetup> {
    const tx = this.db.tx;
    const group = await tx.accountGroup.findUnique({ where: { id } });
    if (!group) throw new NotFoundException('Group not found');
    const data = {
      nameBn: input.nameBn ?? group.nameBn,
      nameEn: input.nameEn === undefined ? group.nameEn : input.nameEn,
      sortOrder: input.sortOrder ?? group.sortOrder,
    };
    await tx.accountGroup.update({ where: { id }, data });
    await this.audit.record({
      entity: 'account_group',
      entityId: id,
      action: 'UPDATE',
      oldValues: { nameBn: group.nameBn, nameEn: group.nameEn, sortOrder: group.sortOrder },
      newValues: data,
    });
    return this.setup();
  }

  async deleteGroup(id: string): Promise<AccountsSetup> {
    const tx = this.db.tx;
    const group = await tx.accountGroup.findUnique({ where: { id } });
    if (!group) throw new NotFoundException('Group not found');
    if (await tx.account.findFirst({ where: { groupId: id }, select: { id: true } })) {
      throw apiError(409, 'IN_USE', 'A group with accounts is not deleted');
    }
    await tx.accountGroup.delete({ where: { id } });
    await this.audit.record({
      entity: 'account_group',
      entityId: id,
      action: 'DELETE',
      oldValues: { nameBn: group.nameBn, kind: group.kind },
    });
    return this.setup();
  }

  // ─────────────────────────── Funds ───────────────────────────

  private async assertFundNameFree(nameBn: string, exceptId: string | null): Promise<void> {
    const taken = await this.db.tx.accountFund.findFirst({
      where: { nameBn, isActive: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (taken) throw apiError(409, 'NAME_TAKEN', 'Another open fund has this name');
  }

  async createFund(input: FundInput): Promise<AccountFundView[]> {
    await this.assertFundNameFree(input.nameBn, null);
    const row = await this.db.tx.accountFund.create({
      data: {
        tenantId: this.context.requireTenantId(),
        nameBn: input.nameBn,
        nameEn: input.nameEn ?? null,
        restricted: input.restricted,
        sortOrder: input.sortOrder,
      },
    });
    await this.audit.record({
      entity: 'account_fund',
      entityId: row.id,
      action: 'CREATE',
      newValues: { nameBn: row.nameBn, restricted: row.restricted },
    });
    return this.fundViews();
  }

  /** Names, order, a restriction (never lifted), closing (only an empty fund; never General). */
  async updateFund(id: string, input: UpdateFundInput): Promise<AccountFundView[]> {
    const tx = this.db.tx;
    const fund = await this.lockFund(id);
    const isActive = input.isActive ?? fund.isActive;
    if (fund.isGeneral && (isActive === false || input.restricted)) {
      throw apiError(422, 'GENERAL_FUND', 'The General fund stays open and unrestricted');
    }
    if (input.nameBn !== undefined || (isActive && !fund.isActive)) {
      await this.assertFundNameFree(input.nameBn ?? fund.nameBn, id);
    }
    if (!isActive && fund.isActive) {
      const money = await this.money(id);
      if (money !== 0) {
        throw apiError(422, 'FUND_NOT_EMPTY', 'A fund is closed only when its money is 0', {
          balancePaisa: money,
        });
      }
    }
    const data = {
      nameBn: input.nameBn ?? fund.nameBn,
      nameEn: input.nameEn === undefined ? fund.nameEn : input.nameEn,
      restricted: fund.restricted || input.restricted === true,
      isActive,
      sortOrder: input.sortOrder ?? fund.sortOrder,
      // Payroll 4c: whether a restricted fund, or one holding a donation fund's money, pays
      // salaries (any other open fund always may; review round 1 of #84).
      paysSalaries: input.paysSalaries ?? fund.paysSalaries,
    };
    await tx.accountFund.update({ where: { id }, data });
    await this.audit.record({
      entity: 'account_fund',
      entityId: id,
      action: 'UPDATE',
      oldValues: {
        nameBn: fund.nameBn,
        nameEn: fund.nameEn,
        restricted: fund.restricted,
        isActive: fund.isActive,
        sortOrder: fund.sortOrder,
        paysSalaries: fund.paysSalaries,
      },
      newValues: data,
    });
    return this.fundViews();
  }

  // ─────────────────────────── Locks and money ───────────────────────────

  /** One writer per request id: a retry in flight waits for the first, then finds its voucher. */
  private async lockRequest(clientRequestId: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'accounts-req:' || (SELECT app_current_tenant_id())::text || ':' || ${clientRequestId}, 0))`;
  }

  /** A fund's row, written (the lock the commit-time check takes too), then read. */
  private async lockFund(id: string): Promise<FundRow> {
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      UPDATE public.account_funds SET updated_at = updated_at
      WHERE id = ${id}::uuid RETURNING id::text`;
    if (rows.length !== 1) throw new NotFoundException('Fund not found');
    return this.db.tx.accountFund.findUniqueOrThrow({ where: { id } });
  }

  /** The fund's money: the database's one definition (account_fund_money). */
  async money(fundId: string): Promise<number> {
    const [row] = await this.db.tx.$queryRaw<{ money: bigint }[]>`
      SELECT public.account_fund_money(${fundId}::uuid) AS money`;
    return Number(row!.money);
  }

  /**
   * The row locks of one or more writes (see the class comment): every fund touched in ascending
   * id order, then every account touched in ascending id order; written where any of the writes
   * lowers it, FOR SHARE otherwise.
   */
  private async lockRows(...writes: Effects[]): Promise<void> {
    const tx = this.db.tx;
    const lowered = (pick: (e: Effects) => Map<string, number>) => {
      const out = new Map<string, boolean>();
      for (const e of writes) {
        for (const [id, change] of pick(e)) out.set(id, (out.get(id) ?? false) || change < 0);
      }
      return [...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    };
    for (const [id, write] of lowered((e) => e.funds)) {
      if (write) {
        await tx.$executeRaw`UPDATE public.account_funds SET updated_at = updated_at WHERE id = ${id}::uuid`;
      } else {
        await tx.$queryRaw`SELECT 1 AS one FROM public.account_funds WHERE id = ${id}::uuid FOR SHARE`;
      }
    }
    for (const [id, write] of lowered((e) => e.accounts)) {
      if (write) {
        await tx.$executeRaw`UPDATE public.accounts SET updated_at = updated_at WHERE id = ${id}::uuid`;
      } else {
        await tx.$queryRaw`SELECT 1 AS one FROM public.accounts WHERE id = ${id}::uuid FOR SHARE`;
      }
    }
  }

  /**
   * No fund and no cash or bank account below zero on any day from `date` on (the database's
   * account_fund_low / account_book_low, under the locks), except a bank account allowed an
   * overdraft (AC-27, read under the locks): every day from the voucher's date moves by the
   * write's change. 409 FUND_BALANCE_LOW names the fund, BOOK_BELOW_ZERO the account, with the
   * lowest balance from that date on (`balancePaisa`) and its day (`onDate`).
   */
  private async requireLow(e: Effects, date: IsoDate): Promise<void> {
    const tx = this.db.tx;
    const low = async (fn: 'fund' | 'book', id: string) => {
      const [row] =
        fn === 'fund'
          ? await tx.$queryRaw<{ day: string; money: bigint }[]>`
              SELECT low_day::text AS day, low_money AS money
              FROM public.account_fund_low(${id}::uuid, ${date}::date)`
          : await tx.$queryRaw<{ day: string; money: bigint }[]>`
              SELECT low_day::text AS day, low_money AS money
              FROM public.account_book_low(${id}::uuid, ${date}::date)`;
      return { day: row!.day, money: Number(row!.money) };
    };
    const lowered = (m: Map<string, number>) =>
      [...m.entries()].filter(([, change]) => change < 0).sort(([a], [b]) => (a < b ? -1 : 1));
    for (const [id, change] of lowered(e.funds)) {
      const l = await low('fund', id);
      if (l.money + change < 0) {
        const fund = await tx.accountFund.findUniqueOrThrow({ where: { id } });
        throw apiError(409, 'FUND_BALANCE_LOW', 'This would take the fund below zero', {
          fund: fundRef(fund),
          balancePaisa: l.money,
          onDate: l.day,
        });
      }
    }
    for (const [id, change] of lowered(e.accounts)) {
      const account = await tx.account.findUniqueOrThrow({ where: { id } });
      if (account.allowOverdraft) continue;
      const l = await low('book', id);
      if (l.money + change < 0) {
        throw apiError(
          409,
          'BOOK_BELOW_ZERO',
          'This would take a cash or bank account below zero',
          {
            account: accountRef(account),
            balancePaisa: l.money,
            onDate: l.day,
          },
        );
      }
    }
  }

  private async accountRules(
    ids: string[],
  ): Promise<Map<string, AccountRule & { row: AccountRow }>> {
    const rows = await this.db.tx.account.findMany({ where: { id: { in: [...new Set(ids)] } } });
    return new Map(
      rows.map((a) => [
        a.id,
        {
          id: a.id,
          kind: a.kind,
          book: a.book,
          systemKey: a.systemKey,
          isActive: a.isActive,
          row: a,
        },
      ]),
    );
  }

  private async systemAccount(key: string): Promise<AccountRow> {
    const row = await this.db.tx.account.findFirst({ where: { systemKey: key } });
    if (!row) throw apiError(409, 'SYSTEM_ACCOUNT_MISSING', `The books need the ${key} account`);
    return row;
  }

  /** The date rules: not after today, not before the books' start, after the lock date. */
  async checkDate(date: IsoDate, settings: AccountsSettingsView): Promise<void> {
    const { today } = await this.today();
    if (date > today) throw apiError(422, 'FUTURE_DATE', 'A voucher is never dated after today');
    if (date < settings.booksStartDate) {
      throw apiError(422, 'BEFORE_START', 'A voucher is dated on or after the books’ start', {
        booksStartDate: settings.booksStartDate,
      });
    }
    if (settings.lockDate && date <= settings.lockDate) {
      throw apiError(409, 'LOCKED', 'Nothing is entered or voided on or before the lock date', {
        lockDate: settings.lockDate,
      });
    }
  }

  /** The next number of a type's year: rolls back with the voucher (no gaps). */
  private async nextNumber(type: VoucherType, year: number): Promise<number> {
    const [row] = await this.db.tx.$queryRaw<{ seq: number }[]>`
      INSERT INTO public.voucher_counters (id, tenant_id, type, year, next_value, updated_at)
      VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), ${type}::voucher_type, ${year}, 2, now())
      ON CONFLICT (tenant_id, type, year)
        DO UPDATE SET next_value = voucher_counters.next_value + 1, updated_at = now()
      RETURNING next_value - 1 AS seq`;
    return Number(row!.seq);
  }

  /**
   * Check and write one voucher (the request lock, if any, is already held): its shape, its funds
   * (known and open), the money of every fund it lowers (locked), then the number, the voucher
   * and its lines. The caller has checked the date. Used by every writer, 3b's posting included.
   * `moneyChecked`: the caller checked the funds' money for this write and others in the same
   * transaction together (the opening journal's replacement).
   */
  async writeVoucher(
    v: VoucherToWrite,
    opts: { moneyChecked?: boolean } = {},
  ): Promise<{ id: string; number: string }> {
    const [written] = await this.writeVouchers([v], opts);
    return written!;
  }

  /**
   * Check and write vouchers of one day together (3b: an online payment and its gateway charge,
   * or their reversals; review round 2 of #80): every row any of them touches is locked first, in
   * the one order (so no voucher's row locks come after another's counter), then each one's shape
   * and funds, the money of all of them together, then in type order each one's counter and at
   * once its row (two of one type each numbered in turn). `lockFunds`: funds the caller changes
   * under these locks (written, in the same order); `underLocks` changes them once every lock is
   * held, before the checks.
   */
  async writeVouchers(
    vs: readonly VoucherToWrite[],
    opts: {
      moneyChecked?: boolean;
      lockFunds?: readonly string[];
      underLocks?: () => Promise<void>;
    } = {},
  ): Promise<{ id: string; number: string }[]> {
    const tx = this.db.tx;
    const date = vs[0]!.date;
    if (vs.some((v) => v.date !== date)) throw new Error('Vouchers written together share a day');
    // The locks first (an account's book never changes), then what the commit will see.
    const ids = vs.flatMap((v) => v.lines.map((l) => l.accountId));
    const books = await this.accountRules(ids);
    const effects = vs.map((v) => effectsOf(v.lines, books, 1));
    const changed: Effects = {
      funds: new Map((opts.lockFunds ?? []).map((id) => [id, -1])),
      accounts: new Map(),
    };
    await this.lockRows(...effects, changed);
    if (opts.underLocks) await opts.underLocks();
    const accounts = await this.accountRules(ids);
    const fundIds = [...new Set(vs.flatMap((v) => v.lines.map((l) => l.fundId)))];
    const funds = new Map(
      (await tx.accountFund.findMany({ where: { id: { in: fundIds } } })).map((f) => [f.id, f]),
    );
    vs.forEach((v, i) => {
      const check = checkVoucher({
        type: v.type,
        purpose: v.purpose,
        lines: v.lines,
        accounts,
        maxLines: v.purpose === 'OPENING' || v.sourceKey ? 200 : undefined,
      });
      if (!check.ok) {
        throw apiError(422, check.problem, 'The voucher does not fit the rules of the books', {
          fundId: check.fundId,
        });
      }
      for (const id of new Set(v.lines.map((l) => l.fundId))) {
        const fund = funds.get(id);
        if (!fund) throw apiError(422, 'FUND_UNKNOWN', 'Fund not found');
        if (!fund.isActive) throw apiError(422, 'FUND_INACTIVE', 'This fund is closed');
      }
      if (v.purpose === 'FUND_TRANSFER' && !v.reversesId) {
        for (const [id, change] of effects[i]!.funds) {
          if (change < 0 && funds.get(id)!.restricted) {
            throw apiError(
              409,
              'FUND_RESTRICTED',
              'Nothing is transferred out of a restricted fund',
            );
          }
        }
      }
    });
    if (!opts.moneyChecked) await this.requireLow(combined(...effects), date);
    // In type order, each voucher's number and at once its row: the database takes a number only
    // from its counter's last step, so two of one type each go in before the next step
    // (verification of round 2 of #80). The answer keeps the order given.
    const year = Number(date.slice(0, 4));
    const written: { id: string; number: string }[] = [];
    const inOrder = vs
      .map((_, i) => i)
      .sort((a, b) => COUNTER_ORDER[vs[a]!.type] - COUNTER_ORDER[vs[b]!.type]);
    for (const i of inOrder) {
      const v = vs[i]!;
      written[i] = await this.insertVoucher(v, year, await this.nextNumber(v.type, year));
    }
    return written;
  }

  /** The voucher's row, its lines and its audit entry (checked, locked and numbered). */
  private async insertVoucher(
    v: VoucherToWrite,
    year: number,
    number: number,
  ): Promise<{ id: string; number: string }> {
    const tx = this.db.tx;
    const row = await tx.voucher.create({
      data: {
        tenantId: this.context.requireTenantId(),
        type: v.type,
        purpose: v.purpose,
        year,
        number,
        voucherDate: dateToDb(v.date),
        narration: v.narration,
        clientRequestId: v.clientRequestId,
        createdById: v.createdById,
        sourceKey: v.sourceKey ?? null,
        reversesId: v.reversesId ?? null,
      },
      select: { id: true },
    });
    await tx.voucherLine.createMany({
      data: v.lines.map((l, i) => ({
        tenantId: this.context.requireTenantId(),
        voucherId: row.id,
        lineNo: i + 1,
        accountId: l.accountId,
        fundId: l.fundId,
        side: l.side,
        amountPaisa: l.amountPaisa,
        note: l.note ?? null,
      })),
    });
    const numberText = voucherNumber(v.type, year, number);
    await this.audit.record({
      entity: 'voucher',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        number: numberText,
        type: v.type,
        purpose: v.purpose,
        date: v.date,
        totalPaisa: voucherTotals(v.lines).debitPaisa,
        lines: v.lines.map((l) => ({
          accountId: l.accountId,
          fundId: l.fundId,
          side: l.side,
          amountPaisa: l.amountPaisa,
        })),
        ...(v.sourceKey ? { sourceKey: v.sourceKey } : {}),
        ...(v.reversesId ? { reversesId: v.reversesId } : {}),
      },
    });
    return { id: row.id, number: numberText };
  }

  /** A retry is answered only when every field and the person match. */
  private async replay(
    clientRequestId: string,
    expected: VoucherToWrite,
  ): Promise<VoucherView | null> {
    const previous = await this.db.tx.voucher.findFirst({
      where: { clientRequestId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!previous) return null;
    const same =
      previous.type === expected.type &&
      previous.purpose === expected.purpose &&
      dateFromDb(previous.voucherDate) === expected.date &&
      previous.narration === expected.narration &&
      previous.createdById === expected.createdById &&
      previous.lines.length === expected.lines.length &&
      previous.lines.every((l, i) => {
        const e = expected.lines[i]!;
        return (
          l.accountId === e.accountId &&
          l.fundId === e.fundId &&
          l.side === e.side &&
          l.amountPaisa === e.amountPaisa &&
          l.note === (e.note ?? null)
        );
      });
    if (!same) throw mismatch();
    return { ...(await this.voucher(previous.id)), replayed: true };
  }

  // ─────────────────────────── Vouchers ───────────────────────────

  /** A voucher entered by hand (OWNER, ADMIN, ACCOUNTANT). Idempotent per clientRequestId. */
  async createVoucher(input: VoucherInput): Promise<VoucherView> {
    await this.lockRequest(input.clientRequestId);
    const v: VoucherToWrite = {
      type: input.type,
      purpose: 'ORDINARY',
      date: input.date,
      narration: input.narration,
      lines: input.lines.map((l) => ({ ...l, note: l.note ?? null })),
      clientRequestId: input.clientRequestId,
      createdById: this.me(),
    };
    const replayed = await this.replay(input.clientRequestId, v);
    if (replayed) return replayed;
    await this.checkDate(input.date, await this.requireStarted());
    const { id } = await this.writeVoucher(v);
    return this.voucher(id);
  }

  /**
   * Money from one fund's cash or bank account to another fund's (a JOURNAL through the fund
   * transfers account, so each fund balances): never out of a restricted fund.
   */
  async createFundTransfer(input: TransferInput): Promise<VoucherView> {
    await this.lockRequest(input.clientRequestId);
    const transfers = await this.systemAccount(SYSTEM_ACCOUNTS.fundTransfers);
    const v: VoucherToWrite = {
      type: 'JOURNAL',
      purpose: 'FUND_TRANSFER',
      date: input.date,
      narration: input.narration,
      lines: fundTransferLines({ ...input, transfersAccountId: transfers.id }),
      clientRequestId: input.clientRequestId,
      createdById: this.me(),
    };
    const replayed = await this.replay(input.clientRequestId, v);
    if (replayed) return replayed;
    await this.checkDate(input.date, await this.requireStarted());
    const books = await this.accountRules([input.fromAccountId, input.toAccountId]);
    for (const id of [input.fromAccountId, input.toAccountId]) {
      if (!books.get(id)?.book) {
        throw apiError(
          422,
          'NOT_A_BOOK_ACCOUNT',
          'A transfer moves money between cash or bank accounts',
        );
      }
    }
    const { id } = await this.writeVoucher(v);
    return this.voucher(id);
  }

  /**
   * The opening balances (OWNER/ADMIN): one opening journal dated the books' start, balanced in
   * each fund against the opening balance account. A new one replaces the live one (a void and
   * the new journal, in one transaction), while the start is not locked.
   */
  async setOpening(input: OpeningInput): Promise<VoucherView> {
    await this.lockRequest(input.clientRequestId);
    const settings = await this.requireStarted();
    const opening = await this.systemAccount(SYSTEM_ACCOUNTS.openingBalance);
    const typed = await this.accountRules(input.lines.map((l) => l.accountId));
    for (const l of input.lines) {
      const a = typed.get(l.accountId);
      if (a && (a.kind === 'INCOME' || a.kind === 'EXPENSE' || a.id === opening.id)) {
        throw apiError(
          422,
          'OPENING_KIND',
          'Opening balances are of assets, liabilities and funds',
        );
      }
    }
    const v: VoucherToWrite = {
      type: 'JOURNAL',
      purpose: 'OPENING',
      date: settings.booksStartDate,
      narration: 'প্রারম্ভিক স্থিতি (Opening balances)',
      lines: openingLines(input.lines, opening.id),
      clientRequestId: input.clientRequestId,
      createdById: this.me(),
    };
    const replayed = await this.replay(input.clientRequestId, v);
    if (replayed) return replayed;
    if (settings.lockDate && settings.booksStartDate <= settings.lockDate) {
      throw apiError(409, 'LOCKED', 'The opening balances are locked', {
        lockDate: settings.lockDate,
      });
    }
    const live = await this.db.tx.voucher.findFirst({
      where: { purpose: 'OPENING', status: 'ACTIVE' },
      include: { lines: true },
    });
    // The void and the new journal together: every row either lowers is locked first (one order,
    // before the counter); only what the two lower in the end counts, on the start and after.
    const books = await this.accountRules([
      ...v.lines.map((l) => l.accountId),
      ...(live?.lines ?? []).map((l) => l.accountId),
    ]);
    const added = effectsOf(v.lines, books, 1);
    const removed = effectsOf(live?.lines ?? [], books, -1);
    await this.lockRows(added, removed);
    await this.requireLow(combined(added, removed), settings.booksStartDate);
    if (live) {
      await this.voidRow(live.id, 'নতুন প্রারম্ভিক স্থিতি (replaced by new opening balances)', {
        moneyChecked: true,
      });
    }
    const { id } = await this.writeVoucher(v, { moneyChecked: true });
    return this.voucher(id);
  }

  /** OWNER/ADMIN: void a voucher once, with a reason; never a posted one, never a locked day. */
  async voidVoucher(id: string, reason: string): Promise<VoucherView> {
    await this.voidRow(id, reason);
    return this.voucher(id);
  }

  private async voidRow(
    id: string,
    reason: string,
    opts: { moneyChecked?: boolean } = {},
  ): Promise<void> {
    const tx = this.db.tx;
    const v = await tx.voucher.findUnique({ where: { id }, include: { lines: true } });
    if (!v) throw new NotFoundException('Voucher not found');
    if (v.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This voucher is already void');
    if (v.sourceKey) {
      throw apiError(409, 'POSTED', 'A posted voucher is reversed by its source, never voided');
    }
    const settings = await this.requireStarted();
    const date = dateFromDb(v.voucherDate);
    if (settings.lockDate && date <= settings.lockDate) {
      throw apiError(409, 'LOCKED', 'Nothing is entered or voided on or before the lock date', {
        lockDate: settings.lockDate,
      });
    }
    // The void takes back what the voucher did: the funds and cash and bank accounts it brought
    // money into are lowered, on its date and after. Locked first; a closed fund or account is
    // never touched (it holds nothing).
    const effects = effectsOf(
      v.lines,
      await this.accountRules(v.lines.map((l) => l.accountId)),
      -1,
    );
    await this.lockRows(effects);
    // Read again under the locks: a second click waits at them for the first void, then is told
    // so (review round 2), before the money it would take is checked.
    const now = await tx.voucher.findUniqueOrThrow({ where: { id }, select: { status: true } });
    if (now.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This voucher is already void');
    const closedFund = await tx.accountFund.findFirst({
      where: { id: { in: [...effects.funds.keys()] }, isActive: false },
    });
    const closedAccount = await tx.account.findFirst({
      where: { id: { in: [...effects.accounts.keys()] }, isActive: false },
    });
    if (closedFund || closedAccount) {
      throw apiError(409, 'VOID_CLOSED', 'A voucher on a closed fund or account is not voided', {
        ...(closedFund ? { fund: fundRef(closedFund) } : {}),
        ...(closedAccount ? { account: accountRef(closedAccount) } : {}),
      });
    }
    if (!opts.moneyChecked) await this.requireLow(effects, date);
    // A void that lowers nothing takes share locks only: two of them meet at the row's update.
    const updated = await tx.voucher.updateMany({
      where: { id, status: 'ACTIVE' },
      data: {
        status: 'VOID',
        voidedAt: this.clock.now(),
        voidedById: this.me(),
        voidReason: reason,
      },
    });
    if (updated.count !== 1) throw apiError(409, 'ALREADY_VOID', 'This voucher is already void');
    await this.audit.record({
      entity: 'voucher',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason },
    });
  }

  async voucher(id: string): Promise<VoucherView> {
    const tx = this.db.tx;
    const v = await tx.voucher.findUnique({
      where: { id },
      include: {
        lines: { orderBy: { lineNo: 'asc' }, include: { account: true, fund: true } },
      },
    });
    if (!v) throw new NotFoundException('Voucher not found');
    return (await this.views([v]))[0]!;
  }

  /** Vouchers with their lines as views (one name lookup for all). */
  async views(
    vouchers: Prisma.VoucherGetPayload<{
      include: { lines: { include: { account: true; fund: true } } };
    }>[],
  ): Promise<VoucherView[]> {
    const tx = this.db.tx;
    const people = [
      ...new Set(
        vouchers.flatMap((v) => [v.createdById, v.voidedById]).filter((x): x is string => !!x),
      ),
    ];
    const [tenant, names] = await Promise.all([
      tx.tenant.findFirstOrThrow({ select: { name: true } }),
      staffNames(tx, people),
    ]);
    return vouchers.map((v) => ({
      id: v.id,
      type: v.type,
      purpose: v.purpose,
      number: voucherNumber(v.type, v.year, v.number),
      date: dateFromDb(v.voucherDate),
      narration: v.narration,
      status: v.status,
      void:
        v.voidedAt && v.voidReason && v.voidedById
          ? {
              at: v.voidedAt.toISOString(),
              reason: v.voidReason,
              by: staffRef(names, v.voidedById),
            }
          : null,
      lines: v.lines.map((l) => ({
        lineNo: l.lineNo,
        account: accountRef(l.account),
        fund: fundRef(l.fund),
        side: l.side,
        amountPaisa: l.amountPaisa,
        note: l.note,
      })),
      totalPaisa: voucherTotals(v.lines).debitPaisa,
      createdBy: v.createdById ? staffRef(names, v.createdById) : null,
      createdAt: v.createdAt.toISOString(),
      posted: v.sourceKey !== null,
      sourceKey: v.sourceKey,
      reversesId: v.reversesId,
      institute: { name: tenant.name },
    }));
  }

  /** Vouchers dated in a period (by type), newest first, void ones included. */
  async listVouchers(q: {
    from: IsoDate;
    to: IsoDate;
    type?: VoucherType;
    page: number;
    pageSize: number;
  }): Promise<VouchersPage> {
    const tx = this.db.tx;
    const where = {
      voucherDate: { gte: dateToDb(q.from), lte: dateToDb(q.to) },
      ...(q.type ? { type: q.type } : {}),
    };
    const [rows, total] = await Promise.all([
      tx.voucher.findMany({
        where,
        include: { lines: { select: { side: true, amountPaisa: true } } },
        orderBy: [{ voucherDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      tx.voucher.count({ where }),
    ]);
    return {
      items: rows.map((v): VoucherSummary => ({
        id: v.id,
        type: v.type,
        purpose: v.purpose,
        number: voucherNumber(v.type, v.year, v.number),
        date: dateFromDb(v.voucherDate),
        narration: v.narration,
        status: v.status,
        totalPaisa: voucherTotals(v.lines).debitPaisa,
        posted: v.sourceKey !== null,
      })),
      page: q.page,
      pageSize: q.pageSize,
      total,
    };
  }
}
