import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// No CORS (plan C, C4). The web apps reach the API on their own origin (`/api`), so no browser
// call of ours is cross-origin: the API sends no Access-Control-* header to anyone, and a page on
// another origin cannot read an answer or send a preflighted call. The Prisma client is a mock.
describe('no CORS (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ client: { $queryRaw: vi.fn() } })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const noCorsHeaders = (headers: Record<string, unknown>): void => {
    const cors = Object.keys(headers).filter((name) =>
      name.toLowerCase().startsWith('access-control-'),
    );
    expect(cors).toEqual([]);
  };

  // The web app's own origin of old, another site, the platform, a LAN phone and "null".
  const origins = [
    'http://localhost:3000',
    'https://elsewhere.example',
    'https://platform.jantrik.com.bd',
    'http://192.168.0.200:3000',
    'null',
  ];

  it.each(origins)('answers no preflight from %s', async (origin) => {
    for (const [path, headers] of [
      ['/auth/refresh', 'content-type,x-jantrik-client'],
      ['/public/admission/some-school/applications', 'x-admission-token'],
      ['/platform/auth/me', 'x-jantrik-client'],
    ] as const) {
      const res = await request(app.getHttpServer())
        .options(path)
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', headers);
      noCorsHeaders(res.headers);
    }
  });

  it.each(origins)('gives a simple request from %s no CORS headers', async (origin) => {
    for (const path of ['/health', '/public/verify/ABCD-EFGH-JKLM']) {
      const res = await request(app.getHttpServer()).get(path).set('Origin', origin);
      noCorsHeaders(res.headers);
    }
  });
});
