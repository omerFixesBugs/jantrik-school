import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Clock } from '../common/clock.js';
import { validateIngestEnv, type IngestEnv } from '../config/ingest-env.js';
import { DEVICES_QUEUE } from '../devices/devices.constants.js';
import { RedisModule } from '../redis/redis.module.js';
import { HikController } from './hik.controller.js';
import { HikService } from './hik.service.js';
import { IngestController } from './ingest.controller.js';
import { IngestPrismaService } from './ingest-prisma.service.js';
import { IngestService } from './ingest.service.js';

/**
 * The root module of the device receiver, a Nest application of its own (own port, own database
 * login, see ingest.bootstrap.ts): ZKTeco's push protocol (`/iclock`) and Hikvision terminals'
 * event push (`/hik/<key>`). Deliberately small: no login, no institute context, no CORS or
 * cookies. It only queues jobs; the API's worker processes them.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Single root .env for the monorepo (cwd is apps/api when run via pnpm/turbo).
      envFilePath: ['../../.env'],
      // Its own variables only (ingest-env.ts): it never needs the API's logins or secrets.
      validate: validateIngestEnv,
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<IngestEnv, true>) => ({
        connection: { url: config.get('REDIS_URL', { infer: true }) },
        prefix: config.get('QUEUE_PREFIX', { infer: true }),
      }),
    }),
    BullModule.registerQueue({ name: DEVICES_QUEUE }),
    RedisModule,
  ],
  controllers: [IngestController, HikController],
  providers: [IngestPrismaService, Clock, IngestService, HikService],
})
export class IngestAppModule {}
