import { Global, Module } from '@nestjs/common';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from './db.service.js';
import { InstituteProvisioning } from './institute-provisioning.service.js';
import { KioskContextInterceptor, KioskTransaction } from './kiosk-transaction.service.js';
import { RequestTransaction } from './request-transaction.service.js';
import { TenantAccessService } from './tenant-access.service.js';
import { TenantContextInterceptor } from './tenant-context.interceptor.js';
import { TenantJobRunner } from './tenant-job-runner.service.js';

@Global()
@Module({
  providers: [
    RequestContext,
    Clock,
    Db,
    RequestTransaction,
    TenantAccessService,
    TenantContextInterceptor,
    TenantJobRunner,
    InstituteProvisioning,
    KioskTransaction,
    KioskContextInterceptor,
  ],
  exports: [
    RequestContext,
    Clock,
    Db,
    RequestTransaction,
    TenantAccessService,
    TenantContextInterceptor,
    TenantJobRunner,
    InstituteProvisioning,
    KioskTransaction,
    KioskContextInterceptor,
  ],
})
export class TenancyModule {}
