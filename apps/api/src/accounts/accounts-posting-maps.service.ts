import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, TenantTx } from '@jantrik/db';
import {
  DEFAULT_METHOD_ACCOUNT,
  DEFAULT_POSTING_ACCOUNTS,
  POSTING_METHODS,
  defaultDonationIncome,
  type HeldReason,
  type PostingMapsView,
  type PostingMethod,
  type postingMapSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { DonationMoneyEvents } from '../donations/donation-money-events.js';
import { FeeMoneyEvents } from '../fees/fee-money-events.js';
import { Db } from '../tenancy/db.service.js';

type MapInput = z.output<typeof postingMapSchema>;
type MapRow = Prisma.AccountsPostingMapGetPayload<object>;
type AccountRow = Prisma.AccountGetPayload<object>;

/** An event that waits: the posting's transaction rolls back and the row is written HELD. */
export class PostingHeld extends Error {
  constructor(
    readonly reason: HeldReason,
    message: string,
  ) {
    super(message);
    this.name = 'PostingHeld';
  }
}

/** One posting (or map change) at a time per institute: short transactions, in turn. */
export async function lockPosting(tx: TenantTx): Promise<void> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext('accounts-posting:' || (SELECT app_current_tenant_id())::text))`;
}

const DEFAULT_KEYS = [
  ...new Set<string>([
    ...Object.values(DEFAULT_METHOD_ACCOUNT),
    ...Object.values(DEFAULT_POSTING_ACCOUNTS),
    'DONATION_GENERAL',
    'DONATION_ZAKAT',
    'DONATION_LILLAH',
    'FUND_TRANSFERS',
  ]),
];

/** Where an event's money goes, as posting reads it (one read per event's transaction). */
export interface PostingTargets {
  method(m: PostingMethod): string;
  feeHead(id: string): { accountId: string; fundId: string };
  fines(): { accountId: string; fundId: string };
  /** A donation fund's income, payout and fund (linked at its first posting). */
  donationFund(id: string): Promise<{ accountId: string; fundId: string; payoutAccountId: string }>;
  /** The expense account of an online payment's gateway charge. */
  gatewayCharges(): string;
  account(key: string): string;
  /** The General fund. */
  general: string;
  /**
   * Books funds to restrict (their donation fund was restricted later), found while the event's
   * vouchers were made and restricted only under their row locks (`restrictFunds`, review round 2
   * of #80: a write lock taken before the ordered ones could deadlock).
   */
  readonly restrict: ReadonlySet<string>;
}

/**
 * The books' maps of where the fees' and the donations' money goes (3b, docs/accounts.md →
 * Posting): a row where the institute chose, the default otherwise; a donation fund's own fund in
 * the books, made (or found by its name) at its first posting and never changed after.
 */
@Injectable()
export class AccountsPostingMaps {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly fees: FeeMoneyEvents,
    private readonly donations: DonationMoneyEvents,
  ) {}

  private async defaults() {
    const tx = this.db.tx;
    const [accounts, general] = await Promise.all([
      tx.account.findMany({
        where: { systemKey: { in: DEFAULT_KEYS } },
        select: { id: true, systemKey: true },
      }),
      tx.accountFund.findFirst({ where: { isGeneral: true }, select: { id: true } }),
    ]);
    const byKey = new Map(accounts.map((a) => [a.systemKey!, a.id]));
    const account = (key: string) => {
      const id = byKey.get(key);
      if (!id) throw new PostingHeld('MAPPING', `The books need the ${key} account`);
      return id;
    };
    if (!general) throw new PostingHeld('MAPPING', 'The books have no General fund');
    // Books started before 3b have no gateway charges account: other expenses take the charge.
    const gatewayCharges = () =>
      byKey.get(DEFAULT_POSTING_ACCOUNTS.gatewayCharges) ??
      account(DEFAULT_POSTING_ACCOUNTS.gatewayChargesFallback);
    return { account, gatewayCharges, general: general.id };
  }

  async targets(): Promise<PostingTargets> {
    const [d, rows] = await Promise.all([
      this.defaults(),
      this.db.tx.accountsPostingMap.findMany(),
    ]);
    const methods = new Map(rows.filter((r) => r.kind === 'METHOD').map((r) => [r.method, r]));
    const heads = new Map(rows.filter((r) => r.kind === 'FEE_HEAD').map((r) => [r.feeHeadId, r]));
    const fines = rows.find((r) => r.kind === 'FEE_FINES');
    const restrict = new Set<string>();
    return {
      method: (m) => methods.get(m)?.accountId ?? d.account(DEFAULT_METHOD_ACCOUNT[m]),
      feeHead: (id) => {
        const r = heads.get(id);
        return r
          ? { accountId: r.accountId, fundId: r.fundId! }
          : { accountId: d.account(DEFAULT_POSTING_ACCOUNTS.feeHead), fundId: d.general };
      },
      fines: () =>
        fines
          ? { accountId: fines.accountId, fundId: fines.fundId! }
          : { accountId: d.account(DEFAULT_POSTING_ACCOUNTS.fines), fundId: d.general },
      donationFund: async (id) => {
        const r = await this.ensureLink(id, d.account, restrict);
        return { accountId: r.accountId, fundId: r.fundId!, payoutAccountId: r.payoutAccountId! };
      },
      gatewayCharges: d.gatewayCharges,
      account: d.account,
      general: d.general,
      restrict,
    };
  }

  /**
   * Restrict these books funds (their donation funds were restricted later), with the funds'
   * row locks already held (AccountsService.writeVouchers' `underLocks`); one restricted
   * meanwhile is left as it is.
   */
  async restrictFunds(ids: Iterable<string>): Promise<void> {
    const tx = this.db.tx;
    for (const id of ids) {
      const changed = await tx.accountFund.updateMany({
        where: { id, restricted: false },
        data: { restricted: true },
      });
      if (changed.count === 0) continue;
      await this.audit.record({
        entity: 'account_fund',
        entityId: id,
        action: 'UPDATE',
        oldValues: { restricted: false },
        newValues: { restricted: true, because: 'DONATION_FUND_RESTRICTED' },
      });
    }
  }

  /**
   * A donation fund's map, made at its first posting: an open fund in the books of the same name
   * and restriction that no other map uses, or a new one; its income account by its kind, its
   * payouts to help paid. A clash (that name taken otherwise) waits for the admin's map. At every
   * posting after, a restricted donation fund's money stays restricted (review round 1 of #80): a
   * donation fund restricted later restricts its books fund too (a restriction only tightens;
   * noted in `restrict`, done under the vouchers' locks), and a link to the General fund (never
   * made here or by a map) holds the event.
   */
  private async ensureLink(
    donationFundId: string,
    account: (key: string) => string,
    restrict: Set<string>,
  ): Promise<MapRow> {
    const tx = this.db.tx;
    const [fund] = await this.donations.funds([donationFundId]);
    if (!fund) throw new PostingHeld('MAPPING', 'Donation fund not found');
    const existing = await tx.accountsPostingMap.findFirst({
      where: { kind: 'DONATION_FUND', donationFundId },
    });
    if (existing) {
      await this.keepRestricted(fund, existing.fundId!, restrict);
      return existing;
    }
    const same = await tx.accountFund.findFirst({ where: { nameBn: fund.nameBn, isActive: true } });
    let fundId: string;
    if (same) {
      if (
        same.isGeneral ||
        same.restricted !== fund.restricted ||
        (await this.fundUsed(same.id, ['DONATION_FUND', 'FEE_HEAD', 'FEE_FINES']))
      ) {
        throw new PostingHeld('MAPPING', 'A fund of this name is in the books already');
      }
      fundId = same.id;
    } else {
      const created = await tx.accountFund.create({
        data: {
          tenantId: this.context.requireTenantId(),
          nameBn: fund.nameBn,
          nameEn: fund.nameEn,
          restricted: fund.restricted,
          sortOrder: 10,
        },
      });
      await this.audit.record({
        entity: 'account_fund',
        entityId: created.id,
        action: 'CREATE',
        newValues: { nameBn: created.nameBn, restricted: created.restricted, donationFundId },
      });
      fundId = created.id;
    }
    return this.create({
      kind: 'DONATION_FUND',
      donationFundId,
      accountId: account(defaultDonationIncome(fund.kind)),
      payoutAccountId: account(DEFAULT_POSTING_ACCOUNTS.payout),
      fundId,
    });
  }

  /**
   * A restricted donation fund's books fund: restricted too (noted for `restrictFunds`, under
   * the vouchers' locks), never General.
   */
  private async keepRestricted(
    fund: { restricted: boolean },
    fundId: string,
    restrict: Set<string>,
  ): Promise<void> {
    if (!fund.restricted) return;
    const books = await this.db.tx.accountFund.findUnique({ where: { id: fundId } });
    if (!books || books.isGeneral) {
      throw new PostingHeld('MAPPING', 'A restricted donation fund’s money never goes to General');
    }
    if (!books.restricted) restrict.add(fundId);
  }

  /** Whether a map of these kinds sends money into this books fund. */
  private async fundUsed(fundId: string, kinds: MapRow['kind'][]): Promise<boolean> {
    const row = await this.db.tx.accountsPostingMap.findFirst({
      where: { fundId, kind: { in: kinds } },
      select: { id: true },
    });
    return row !== null;
  }

  private async create(data: Omit<Prisma.AccountsPostingMapUncheckedCreateInput, 'tenantId'>) {
    const row = await this.db.tx.accountsPostingMap.create({
      data: { ...data, tenantId: this.context.requireTenantId() },
    });
    await this.audit.record({
      entity: 'accounts_posting_map',
      entityId: row.id,
      action: 'CREATE',
      newValues: mapValues(row),
    });
    return row;
  }

  /** `GET /accounts/postings/maps`. */
  async view(): Promise<PostingMapsView> {
    const tx = this.db.tx;
    const [rows, heads, funds] = await Promise.all([
      tx.accountsPostingMap.findMany(),
      this.fees.heads(),
      this.donations.funds(),
    ]);
    let d: Awaited<ReturnType<AccountsPostingMaps['defaults']>>;
    try {
      d = await this.defaults();
    } catch (error) {
      if (error instanceof PostingHeld) {
        throw apiError(409, 'SYSTEM_ACCOUNT_MISSING', error.message);
      }
      throw error;
    }
    const methods = new Map(rows.filter((r) => r.kind === 'METHOD').map((r) => [r.method, r]));
    const headRows = new Map(
      rows.filter((r) => r.kind === 'FEE_HEAD').map((r) => [r.feeHeadId, r]),
    );
    const fundRows = new Map(
      rows.filter((r) => r.kind === 'DONATION_FUND').map((r) => [r.donationFundId, r]),
    );
    const fines = rows.find((r) => r.kind === 'FEE_FINES');
    return {
      methods: POSTING_METHODS.map((method) => {
        const r = methods.get(method);
        return {
          method,
          accountId: r?.accountId ?? d.account(DEFAULT_METHOD_ACCOUNT[method]),
          isDefault: !r,
        };
      }),
      fines: fines
        ? { accountId: fines.accountId, fundId: fines.fundId!, isDefault: false }
        : {
            accountId: d.account(DEFAULT_POSTING_ACCOUNTS.fines),
            fundId: d.general,
            isDefault: true,
          },
      feeHeads: heads.map((h) => {
        const r = headRows.get(h.id);
        return {
          feeHeadId: h.id,
          nameBn: h.nameBn,
          nameEn: h.nameEn,
          isActive: h.isActive,
          accountId: r?.accountId ?? d.account(DEFAULT_POSTING_ACCOUNTS.feeHead),
          fundId: r?.fundId ?? d.general,
          isDefault: !r,
        };
      }),
      donationFunds: funds.map((f) => {
        const r = fundRows.get(f.id);
        return {
          donationFundId: f.id,
          nameBn: f.nameBn,
          nameEn: f.nameEn,
          kind: f.kind,
          restricted: f.restricted,
          isActive: f.isActive,
          accountId: r?.accountId ?? d.account(defaultDonationIncome(f.kind)),
          payoutAccountId: r?.payoutAccountId ?? d.account(DEFAULT_POSTING_ACCOUNTS.payout),
          fundId: r?.fundId ?? null,
          isDefault: !r,
        };
      }),
    };
  }

  private async activeAccount(id: string, ok: (a: AccountRow) => boolean, what: string) {
    const a = await this.db.tx.account.findUnique({ where: { id } });
    if (!a || !a.isActive || !ok(a)) {
      throw apiError(422, 'MAP_ACCOUNT', `Choose an open ${what} account`);
    }
    return a;
  }

  private async activeFund(id: string) {
    const f = await this.db.tx.accountFund.findUnique({ where: { id } });
    if (!f || !f.isActive) throw apiError(422, 'MAP_FUND', 'Choose an open fund');
    return f;
  }

  /**
   * `PUT /accounts/postings/maps` (OWNER/ADMIN): one map, for events posted from now on (a
   * posted voucher never changes). A donation fund's fund is chosen once (before its first
   * posting): a restricted donation fund's money stays in a restricted fund no other uses.
   */
  async put(input: MapInput): Promise<PostingMapsView> {
    const tx = this.db.tx;
    await lockPosting(tx);
    const income = (a: AccountRow) => a.kind === 'INCOME';
    let where: Prisma.AccountsPostingMapWhereInput;
    let data: { accountId: string; fundId?: string; payoutAccountId?: string };
    let create: Omit<Prisma.AccountsPostingMapUncheckedCreateInput, 'tenantId'>;
    switch (input.kind) {
      case 'METHOD': {
        await this.activeAccount(input.accountId, (a) => a.book !== null, 'cash or bank');
        where = { kind: 'METHOD', method: input.method };
        data = { accountId: input.accountId };
        create = { kind: 'METHOD', method: input.method, accountId: input.accountId };
        break;
      }
      case 'FEE_FINES':
      case 'FEE_HEAD': {
        if (input.kind === 'FEE_HEAD') {
          const head = await this.fees.head(input.feeHeadId);
          if (!head) throw new NotFoundException('Fee head not found');
        }
        await this.activeAccount(input.accountId, income, 'income');
        await this.activeFund(input.fundId);
        if (await this.fundUsed(input.fundId, ['DONATION_FUND'])) {
          throw apiError(409, 'FUND_MIXED', 'This fund holds a donation fund’s money');
        }
        data = { accountId: input.accountId, fundId: input.fundId };
        where =
          input.kind === 'FEE_HEAD'
            ? { kind: 'FEE_HEAD', feeHeadId: input.feeHeadId }
            : { kind: 'FEE_FINES' };
        create =
          input.kind === 'FEE_HEAD'
            ? { kind: 'FEE_HEAD', feeHeadId: input.feeHeadId, ...data }
            : { kind: 'FEE_FINES', ...data };
        break;
      }
      case 'DONATION_FUND': {
        const [fund] = await this.donations.funds([input.donationFundId]);
        if (!fund) throw new NotFoundException('Donation fund not found');
        await this.activeAccount(input.accountId, income, 'income');
        await this.activeAccount(input.payoutAccountId, (a) => a.kind === 'EXPENSE', 'expense');
        where = { kind: 'DONATION_FUND', donationFundId: input.donationFundId };
        data = { accountId: input.accountId, payoutAccountId: input.payoutAccountId };
        const existing = await tx.accountsPostingMap.findFirst({ where });
        if (existing) {
          if (input.fundId && input.fundId !== existing.fundId) {
            throw apiError(409, 'LINK_FIXED', 'A donation fund’s fund in the books never changes');
          }
          create = { kind: 'DONATION_FUND', ...data };
          break;
        }
        if (!input.fundId) {
          throw apiError(422, 'MAP_FUND', 'Choose the donation fund’s fund in the books');
        }
        const target = await this.activeFund(input.fundId);
        if (target.isGeneral) {
          throw apiError(
            422,
            'MAP_GENERAL',
            'A donation fund has a fund of its own, never General',
          );
        }
        if (fund.restricted && !target.restricted) {
          throw apiError(
            422,
            'FUND_RESTRICTION',
            'A restricted donation fund’s money stays restricted',
          );
        }
        const taken = await tx.accountsPostingMap.findFirst({
          where: { kind: 'DONATION_FUND', fundId: target.id },
          select: { id: true },
        });
        if (taken) throw apiError(409, 'FUND_LINKED', 'Another donation fund uses this fund');
        if (await this.fundUsed(target.id, ['FEE_HEAD', 'FEE_FINES'])) {
          throw apiError(409, 'FUND_MIXED', 'Fees go into this fund');
        }
        create = {
          kind: 'DONATION_FUND',
          donationFundId: input.donationFundId,
          fundId: target.id,
          ...data,
        };
        break;
      }
    }
    const existing = await tx.accountsPostingMap.findFirst({ where });
    if (existing) {
      const row = await tx.accountsPostingMap.update({ where: { id: existing.id }, data });
      await this.audit.record({
        entity: 'accounts_posting_map',
        entityId: row.id,
        action: 'UPDATE',
        oldValues: mapValues(existing),
        newValues: mapValues(row),
      });
    } else {
      await this.create(create);
    }
    return this.view();
  }
}

function mapValues(r: MapRow): Prisma.InputJsonValue {
  return {
    kind: r.kind,
    ...(r.feeHeadId ? { feeHeadId: r.feeHeadId } : {}),
    ...(r.donationFundId ? { donationFundId: r.donationFundId } : {}),
    ...(r.method ? { method: r.method } : {}),
    accountId: r.accountId,
    ...(r.fundId ? { fundId: r.fundId } : {}),
    ...(r.payoutAccountId ? { payoutAccountId: r.payoutAccountId } : {}),
  };
}
