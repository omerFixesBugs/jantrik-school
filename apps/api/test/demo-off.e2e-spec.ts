import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// The whole app without demo mode (JANTRIK_DEMO unset, as everywhere but the demo server): its
// public endpoints, the "Try Jantrik" accounts and the demo inbox, do not exist. Runs without
// Docker: the Prisma client is replaced by a mock.
describe('the demo endpoints without demo mode (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ client: {} })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('answer 404, without a login and with a phone', async () => {
    for (const path of [
      '/public/demo',
      '/public/demo/inbox',
      '/public/demo/inbox?phone=01711000001',
    ]) {
      const res = await request(app.getHttpServer()).get(path);
      expect(res.status, path).toBe(404);
      expect(JSON.stringify(res.body), path).not.toMatch(/password|accounts|"text"/);
    }
  });
});
