import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { RequestContext, type JantrikClsStore } from '../common/request-context.js';
import { AccountsPostingService, type PostingRunOptions } from './accounts-posting.service.js';

/**
 * A report first posts what waits: a short run of the new events only (held ones are tried
 * nightly, on "Post now" and after a hand-made change, review round 2 of #80), so a report never
 * waits long.
 */
export const BEFORE_REPORT: PostingRunOptions = { maxEvents: 100, budgetMs: 3_000 };
/** "Post now": also a week behind the cursor (a late commit), and the held ones again. */
export const ON_DEMAND: PostingRunOptions = {
  maxEvents: 500,
  budgetMs: 8_000,
  heldMax: 200,
  sweep: true,
};

/** What "Post now" did, left on its request for the handler (PostNowGuard). */
export interface PostNowResult {
  posted: number;
  skipped: number;
  held: number;
}
export type WithPostNow = { postNow?: PostNowResult };
/** However slow a posting is, the report goes on after this long (the posting finishes alone). */
const REPORT_WAITS_MS = BEFORE_REPORT.budgetMs! + 2_000;

/**
 * Before the overview and every report (3b, review round 1 of #80): post the fees' and the
 * donations' money that waits, before the report's own transaction opens (a guard runs before the
 * request's transaction interceptor), so a report holds one connection and its 15 s are its own.
 * The run is nobody's doing (an empty context: its audit entries name no person, as a queued run's
 * do), bounded by its budget and by a wait the report never exceeds, and it never fails the report
 * (a read-only institute posts nothing, quietly).
 */
@Injectable()
export class PostFirstGuard implements CanActivate {
  constructor(
    private readonly posting: AccountsPostingService,
    private readonly context: RequestContext,
    private readonly cls: ClsService<JantrikClsStore>,
  ) {}

  async canActivate(): Promise<boolean> {
    const tenantId = this.context.principal?.tenantId;
    if (!tenantId) return true;
    const run = this.cls.run({ ifNested: 'override' }, () =>
      this.posting.catchUp(tenantId, BEFORE_REPORT),
    );
    let timer: NodeJS.Timeout | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REPORT_WAITS_MS);
      timer.unref();
    });
    try {
      await Promise.race([run, enough]);
    } finally {
      clearTimeout(timer);
    }
    return true;
  }
}

/**
 * "Post now" (`POST /accounts/postings/sync`, review round 2 of #80): like a report's run, before
 * the request's transaction and as no one (its audit entries name no person, so it never counts
 * as a hand-made change), but the whole run, waited for; the handler then reads the status in the
 * request's own transaction. A failure is logged (catchUp) and the status says what waits.
 */
@Injectable()
export class PostNowGuard implements CanActivate {
  constructor(
    private readonly posting: AccountsPostingService,
    private readonly context: RequestContext,
    private readonly cls: ClsService<JantrikClsStore>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const tenantId = this.context.principal?.tenantId;
    if (!tenantId) return true;
    const r = await this.cls.run({ ifNested: 'override' }, () =>
      this.posting.catchUp(tenantId, ON_DEMAND),
    );
    ctx.switchToHttp().getRequest<WithPostNow>().postNow = {
      posted: r.posted,
      skipped: r.skipped,
      held: r.held,
    };
    return true;
  }
}
