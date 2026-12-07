import type { NextFunction, Request, Response } from 'express';

/**
 * Fetch Metadata on /auth/* and /platform/* (plan C, C6; docs/auth.md → Requests from other
 * sites). The web app reaches the API on its own origin (`/api`), so every real browser call of
 * ours is `same-origin`. A browser marks a request another site's page started (a form posted
 * from elsewhere, a script on a sibling host such as `platform.` calling `app.`) as `cross-site`
 * or `same-site`: those are refused. No header passes: the mobile app, servers, old browsers and
 * plain http on a LAN send none; so do `same-origin` and `none` (an address typed or bookmarked).
 */
export function isFromAnotherSite(secFetchSite: string | undefined): boolean {
  const site = (secFetchSite ?? '').trim().toLowerCase();
  return site === 'cross-site' || site === 'same-site';
}

/**
 * Express middleware for /auth and /platform, mounted in configureApp before every guard: it
 * answers before the rate limits, the session lookup and the database. Refusing a login form
 * posted from another site closes login CSRF, and a code request posted from elsewhere sends no
 * SMS.
 */
export function refuseCrossSite(req: Request, res: Response, next: NextFunction): void {
  if (!isFromAnotherSite(req.get('Sec-Fetch-Site'))) {
    next();
    return;
  }
  res.status(403).json({
    statusCode: 403,
    code: 'CROSS_SITE_REFUSED',
    message: 'Requests from other sites are refused',
  });
}
