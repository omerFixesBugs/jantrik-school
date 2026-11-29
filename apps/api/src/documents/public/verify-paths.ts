import type { NextFunction, Request, Response } from 'express';

/**
 * Mounted on /public/verify before the guards and the router (app.setup.ts): every answer there
 * carries `Cache-Control: no-store` (the API's own 429 included), and a path segment that cannot
 * be decoded (a broken percent escape) is replaced by a malformed code, so the route answers it as
 * it answers every code that is not one: the same 404, counted as a miss (review of #56, 4, 5).
 */
export function verifyPaths(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  try {
    decodeURIComponent(req.path);
  } catch {
    // Relative to the mount: the router sees /public/verify/-, which no code can be.
    req.url = '/-';
  }
  next();
}
