import type { NextFunction, Request, Response } from 'express';

/**
 * The sign-in routes accept only JSON (docs/auth.md → Requests from other sites). A page on
 * another site can auto-submit a form (urlencoded, multipart or text/plain) to /auth/login with
 * the attacker's own credentials; the API would parse it and set the refresh cookie, signing the
 * victim's browser in as the attacker (login CSRF). Plan C's Fetch Metadata rule refuses such a
 * form in browsers that mark it; this rule closes it in every browser: a form cannot send
 * `application/json`, and a script on another site cannot send it without a CORS preflight, which
 * the API never answers (no CORS).
 *
 * JSON is `application/json` exactly, in any letter case, with well-formed parameters
 * (RFC 9110: `; name=value`, the value a token or a quoted string; OWS around `;`). Nothing else:
 * not `+json` types, not a list of types, not a parameter that does not parse. The body parser
 * reads only up to the first `;` and would take `application/json; x=, text/plain` for JSON, while
 * a browser's own reading of such a value may differ: refusing anything but one well-formed media
 * type leaves no reading under which a request sent without a preflight passes here.
 */
const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
/** qdtext (HTAB, SP, %x21, %x23-5B, %x5D-7E, obs-text) or a quoted-pair. */
const QUOTED_STRING =
  '"(?:[\\t \\x21\\x23-\\x5b\\x5d-\\x7e\\x80-\\xff]|\\\\[\\t \\x21-\\x7e\\x80-\\xff])*"';
const OWS = '[ \\t]*';
/**
 * Unambiguous, so it runs in linear time on any value: the whitespace after a `;` belongs to the
 * parameter that follows it, or to the next `;`, never to both.
 */
const JSON_MEDIA_TYPE = new RegExp(
  `^${OWS}application/json(?:${OWS};(?:${OWS}${TOKEN}=(?:${TOKEN}|${QUOTED_STRING}))?)*${OWS}$`,
  'i',
);

export function isJsonMediaType(contentType: string | undefined): boolean {
  return contentType !== undefined && JSON_MEDIA_TYPE.test(contentType);
}

/** Methods that carry no body the API reads: never refused here. */
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Express middleware for /auth and /platform, mounted in configureApp right after the Fetch
 * Metadata rule and before the cookie parser, the body parsers and every guard: any other method
 * must say `Content-Type: application/json`, with a body or without one (logout, a refresh by
 * cookie), else 415 JSON_REQUIRED. So a form posted from anywhere sets no cookie, sends no SMS and
 * counts no attempt or rate limit.
 */
export function requireJson(req: Request, res: Response, next: NextFunction): void {
  if (READS.has(req.method) || isJsonMediaType(req.get('Content-Type'))) {
    next();
    return;
  }
  res.status(415).json({
    statusCode: 415,
    code: 'JSON_REQUIRED',
    message: 'Send the request as JSON (Content-Type: application/json)',
  });
}
