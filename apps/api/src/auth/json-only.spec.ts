import type { NextFunction, Request, Response } from 'express';
import { isJsonMediaType, requireJson } from './json-only.js';

// The sign-in routes accept only JSON (docs/auth.md → Requests from other sites): a form can't
// send `application/json`, and a script on another site can't send it without a preflight, which
// the API never answers (no CORS). So nothing another site's page sends reaches /auth/* or
// /platform/*, whatever the browser, with or without Fetch Metadata.

describe('isJsonMediaType (Content-Type)', () => {
  it.each([
    'application/json',
    'application/json; charset=utf-8',
    'application/json;charset=UTF-8',
    'application/json ; charset=utf-8',
    'application/json; charset="utf-8"',
    'application/json; charset=utf-8; x-extra=1',
    'application/json;\tcharset=utf-8',
    // A quoted value may hold what would otherwise end the type (RFC 9110 quoted-string).
    'application/json; x="a; b, text/plain"',
    'application/json; x="a \\" b"',
    // An empty parameter is allowed by RFC 9110 (and still read as JSON by browsers).
    'application/json;',
    'Application/JSON',
    'APPLICATION/JSON; CHARSET=UTF-8',
    ' application/json ',
  ])('JSON: %j', (value) => {
    expect(isJsonMediaType(value)).toBe(true);
  });

  it.each([
    // What a form or a script sends without a preflight (the CORS-safelisted types).
    'application/x-www-form-urlencoded',
    'application/x-www-form-urlencoded; charset=UTF-8',
    'multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW',
    'text/plain',
    'text/plain;charset=UTF-8',
    // Other JSON-like types: the body parser leaves them unread, so they are not JSON here.
    'application/json-patch+json',
    'application/merge-patch+json',
    'application/vnd.api+json',
    'application/problem+json',
    'application/jsonx',
    'application/json5',
    'text/json',
    'application/*',
    '*/*',
    'json',
    // More than one type, or parameters that do not parse. A browser may read such a value
    // differently from the server, while the body parser, which reads only up to the first `;`,
    // would still parse `application/json; x=, text/plain` as JSON: refusing them all leaves no
    // reading under which a request a browser sent without a preflight is taken for JSON.
    'application/json, text/plain',
    'text/plain, application/json',
    'application/json; x=, text/plain',
    'application/json; charset=utf-8, text/plain',
    'application/json; x="a", text/plain',
    'text/plain; application/json',
    'text/plain; x=application/json',
    'application/json text/plain',
    'application/json; charset',
    'application/json; charset=',
    'application/json; charset = utf-8',
    'application/json; charset="utf-8',
    'application/json; x="a\\"',
    'application/json\u0000',
    'application/json; x=\u0001',
    '',
    undefined,
  ])('not JSON: %j', (value) => {
    expect(isJsonMediaType(value)).toBe(false);
  });

  it('reads a long hostile value in linear time (no regex backtracking blow-up)', () => {
    for (const value of [
      `application/json${' ;'.repeat(4000)}!`,
      `application/json${'; a=b'.repeat(2000)}, text/plain`,
      `application/json; x="${'\\"'.repeat(4000)}`,
      `application/json${' '.repeat(8000)}x`,
    ]) {
      const started = performance.now();
      expect(isJsonMediaType(value)).toBe(false);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });
});

describe('requireJson (the middleware)', () => {
  function run(method: string, contentType: string | undefined) {
    const req = {
      method,
      get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : undefined),
    };
    const res = { status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    const next = vi.fn();
    requireJson(req as unknown as Request, res as unknown as Response, next as NextFunction);
    return { res, next };
  }

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND'])(
    '%s without JSON → 415 JSON_REQUIRED, and nothing after it runs',
    (method) => {
      for (const type of [
        undefined,
        'application/x-www-form-urlencoded',
        'multipart/form-data; boundary=x',
        'text/plain',
      ]) {
        const { res, next } = run(method, type);
        expect(res.status).toHaveBeenCalledWith(415);
        expect(res.json).toHaveBeenCalledWith({
          statusCode: 415,
          code: 'JSON_REQUIRED',
          message: expect.any(String),
        });
        expect(next).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s with JSON goes on', (method) => {
    for (const type of ['application/json', 'application/json; charset=utf-8']) {
      const { res, next } = run(method, type);
      expect(next).toHaveBeenCalledOnce();
      expect(res.status).not.toHaveBeenCalled();
    }
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])('%s goes on whatever its Content-Type', (method) => {
    for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded']) {
      const { res, next } = run(method, type);
      expect(next).toHaveBeenCalledOnce();
      expect(res.status).not.toHaveBeenCalled();
    }
  });
});
