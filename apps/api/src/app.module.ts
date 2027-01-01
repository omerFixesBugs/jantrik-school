import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ClsModule } from 'nestjs-cls';
import { AdmissionModule } from './admission/admission.module.js';
import { AppearanceModule } from './appearance/appearance.module.js';
import { AttendanceModule } from './attendance/attendance.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BoardingModule } from './boarding/boarding.module.js';
import { DevicesModule } from './devices/devices.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { ExamsModule } from './exams/exams.module.js';
import { ExportsModule } from './exports/exports.module.js';
import { FeesModule } from './fees/fees.module.js';
import { FilesModule } from './files/files.module.js';
import {
  JwtAuthGuard,
  ModuleGuard,
  RateLimitGuard,
  RolesGuard,
  TenantHeaderGuard,
} from './common/guards.js';
import { PrismaErrorFilter } from './common/prisma-error.filter.js';
import { ZodValidationPipe } from './common/zod.js';
import { validateEnv, type Env } from './config/env.js';
import { AccountsModule } from './accounts/accounts.module.js';
import { PayrollModule } from './payroll/payroll.module.js';
import { DiaryModule } from './diary/diary.module.js';
import { DonationsModule } from './donations/donations.module.js';
import { ExitsModule } from './exits/exits.module.js';
import { DemoLockGuard, DemoModule } from './demo/demo.module.js';
import { HealthModule } from './health/health.module.js';
import { HifzModule } from './hifz/hifz.module.js';
import { LessonEvalModule } from './lesson-eval/lesson-eval.module.js';
import { RoutineModule } from './routine/routine.module.js';
import { AssessmentModule } from './assessment/assessment.module.js';
import { ExamBoardsModule } from './exam-boards/exam-boards.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { InstituteProfileModule } from './institute/institute-profile.module.js';
import { MeModule } from './me/me.module.js';
import { NoticesModule } from './notices/notices.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PlanModule } from './plan/plan.module.js';
import { BillingModule } from './billing/billing.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PromotionModule } from './promotion/promotion.module.js';
import { LibraryModule } from './library/library.module.js';
import { TransportModule } from './transport/transport.module.js';
import { WebsiteModule } from './website/website.module.js';
import { AssetsModule } from './assets/assets.module.js';
import { SupportModule } from './support/support.module.js';
import { LogRetentionModule } from './retention/log-retention.module.js';
import { RecycleBinModule } from './recycle-bin/recycle-bin.module.js';
import { RedisModule } from './redis/redis.module.js';
import { SmsModule } from './sms/sms.module.js';
import { SetupModule } from './setup/setup.module.js';
import { StaffAttendanceModule } from './staff-attendance/staff-attendance.module.js';
import { StaffLeaveModule } from './staff-leave/staff-leave.module.js';
import { StaffModule } from './staff/staff.module.js';
import { RosterExportsModule } from './students/roster-exports.js';
import { StudentsModule } from './students/students.module.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { PlatformAuthGuard } from './platform/platform-auth.guard.js';
import { PlatformContextInterceptor } from './platform/platform-context.interceptor.js';
import { PlatformModule } from './platform/platform.module.js';
import { SignupModule } from './signup/signup.module.js';
import { QueueWorkers } from './queue-workers.js';
import { TenantContextInterceptor } from './tenancy/tenant-context.interceptor.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Single root .env for the monorepo (cwd is apps/api when run via pnpm/turbo).
      envFilePath: ['../../.env'],
      validate: validateEnv,
    }),
    // AsyncLocalStorage per request (principal, RLS transaction, afterCommit queue).
    ClsModule.forRoot({ global: true, middleware: { mount: true, saveReq: true, saveRes: true } }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: { url: config.get('REDIS_URL', { infer: true }) },
        prefix: config.get('QUEUE_PREFIX', { infer: true }),
      }),
      // QueueWorkers starts the workers, unless QUEUE_WORKERS=false (a separate worker process).
      extraOptions: { manualRegistration: true },
    }),
    RedisModule,
    PrismaModule,
    TenancyModule,
    AuditModule,
    FilesModule,
    SmsModule,
    AuthModule,
    HealthModule,
    DemoModule,
    MeModule,
    AppearanceModule,
    InstituteProfileModule,
    StudentsModule,
    RosterExportsModule,
    SetupModule,
    PlanModule,
    BillingModule,
    StaffModule,
    ImportsModule,
    AdmissionModule,
    AttendanceModule,
    DevicesModule,
    StaffAttendanceModule,
    StaffLeaveModule,
    FeesModule,
    PaymentsModule,
    ExamsModule,
    PromotionModule,
    HifzModule,
    LessonEvalModule,
    RoutineModule,
    DiaryModule,
    ExamBoardsModule,
    AssessmentModule,
    DonationsModule,
    AccountsModule,
    PayrollModule,
    BoardingModule,
    NoticesModule,
    // Phase 2 item 4: the library (docs/library.md).
    LibraryModule,
    // Phase 2 item 5: transport (docs/transport.md).
    TransportModule,
    // Phase 2 item 6: the asset register (docs/assets.md).
    AssetsModule,
    // Phase 2 item 7b: support tickets, the institute's side (docs/platform.md → Support tickets).
    SupportModule,
    // Phase 2 item 7a: the recycle bin (docs/recycle-bin.md).
    RecycleBinModule,
    // Item 8c: the institute website builder, phase 1 (docs/website.md): nothing public.
    WebsiteModule,
    DocumentsModule,
    ExportsModule,
    ExitsModule,
    LogRetentionModule,
    PlatformModule,
    // Self-serve sign-up, the server side (self-serve step 6a).
    SignupModule,
  ],
  providers: [
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    // Order matters: authenticate, check the page's tenant, rate-limit (per user if known),
    // then roles, then module.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // /platform/* (Jantrik's own admins): their own session cookie, never institute tokens.
    { provide: APP_GUARD, useClass: PlatformAuthGuard },
    { provide: APP_GUARD, useClass: TenantHeaderGuard },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: ModuleGuard },
    // The demo server's locks (JANTRIK_DEMO only): after authentication, roles and module.
    { provide: APP_GUARD, useClass: DemoLockGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: PlatformContextInterceptor },
    { provide: APP_FILTER, useClass: PrismaErrorFilter },
    QueueWorkers,
  ],
})
export class AppModule {}
