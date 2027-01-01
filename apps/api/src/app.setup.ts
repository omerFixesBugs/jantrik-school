import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { refuseCrossSite } from './auth/fetch-metadata.js';
import { requireJson } from './auth/json-only.js';
import { parseTrustProxy, type Env } from './config/env.js';
import { verifyPaths } from './documents/public/verify-paths.js';
import { signalBodyReader } from './payments/public/signal-body.js';

/** HTTP hardening shared by main.ts and the e2e tests. */
export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const express = app as NestExpressApplication;

  express.set('trust proxy', parseTrustProxy(config.get('TRUST_PROXY', { infer: true })));
  express.disable('x-powered-by');
  app.use(helmet());
  // Plan C, C6: what a browser marks as another site's request never reaches the auth, the
  // platform or the kiosk login's routes (cookie sessions; before the guards, the rate limits and
  // the database; docs/auth.md), nor the sign-up's (self-serve step 6a: it sends codes and signs
  // a new owner in).
  app.use(['/auth', '/platform', '/kiosk', '/public/signup'], refuseCrossSite);
  // And they accept only JSON (login CSRF in every browser, with or without Fetch Metadata): a
  // write that is not `application/json` gets 415 before the cookie parser, the body parsers, the
  // guards and the rate limits (docs/auth.md → Requests from other sites).
  app.use(['/auth', '/platform', '/kiosk', '/public/signup'], requireJson);
  app.use(cookieParser());
  // The gateway's return and IPN bodies (sprint 1 P7a2): read here, before the app's own
  // parsers, as a flat form of at most 16 KB (docs/payments.md → Signals).
  app.use('/public/payments', signalBodyReader);
  // The public document verification (sprint 1 P9a, review of #56, 4 and 5): never cached, set
  // before the guards so every answer has it (the API's own 429 too); and a path Express could not
  // decode (a broken percent escape) is no code: it goes on as a malformed one, so it gets the same
  // 404 as an unknown code, counted as a miss, instead of a 400 that echoes the segment.
  app.use('/public/verify', verifyPaths);
  // No CORS (plan C, C4): the web apps reach the API on their own origin (`/api`), so the API
  // sends no Access-Control-* header to anyone. A script on another origin can neither read an
  // answer nor send Authorization or X-Jantrik-Client (the preflight fails; docs/auth.md).
  app.enableShutdownHooks();
}
