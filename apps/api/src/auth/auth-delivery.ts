import type { ConfigService } from '@nestjs/config';
import type { AuthClient, AuthResponse } from '@jantrik/shared';
import type { Request, Response } from 'express';
import { refreshCookieSecure } from '../config/dev-lan.js';
import type { Env } from '../config/env.js';
import { REFRESH_TTL_SEC, type SessionMeta } from './session.service.js';

export const REFRESH_COOKIE = 'jantrik_rt';
/**
 * The refresh cookie's path: the API is on the web app's own origin under `/api` (plan C, C3), so
 * the browser sends it only to /api/auth/*, never to the web app's pages. Host-only (no Domain).
 */
export const REFRESH_COOKIE_PATH = '/api/auth';

/** The refresh cookie's options (httpOnly, SameSite=Strict, Secure unless a dev LAN). */
export function refreshCookieOptions(config: ConfigService<Env, true>) {
  return {
    httpOnly: true,
    secure: refreshCookieSecure({
      NODE_ENV: config.get('NODE_ENV', { infer: true }),
      DEV_LAN: config.get('DEV_LAN', { infer: true }),
      COOKIE_SECURE: config.get('COOKIE_SECURE', { infer: true }),
    }),
    sameSite: 'strict' as const,
    path: REFRESH_COOKIE_PATH,
  };
}

/**
 * A sign-in's answer as the client gets it: web gets the refresh token as a cookie only; mobile
 * gets it in the body. The login routes and the sign-up's sign-in (self-serve step 6a) alike.
 */
export function deliverAuth(
  config: ConfigService<Env, true>,
  response: AuthResponse,
  client: AuthClient,
  res: Response,
): AuthResponse {
  if (client === 'mobile') return response;
  const { refreshToken, ...body } = response;
  if (refreshToken) {
    res.cookie(REFRESH_COOKIE, refreshToken, {
      ...refreshCookieOptions(config),
      maxAge: REFRESH_TTL_SEC * 1000,
    });
  }
  return body;
}

/** The session's address and browser, as a sign-in records them. */
export function sessionMeta(req: Request): SessionMeta {
  return {
    ip: req.ip ?? null,
    userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
  };
}
