import { Injectable, type CanActivate } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { RequestContext, type JantrikClsStore } from '../common/request-context.js';
import { AccountsPostingService, type PostingRunOptions } from './accounts-posting.service.js';

/** A report first posts what waits: a short run, so a report never waits long. */
export const BEFORE_REPORT: PostingRunOptions = { maxEvents: 100, budgetMs: 3_000, heldMax: 20 };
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
