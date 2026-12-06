import { isPlatformRequest, type PlatformOriginEnv } from './platform-origin.js';

// /platform/* answers only the platform's own web app (plan C, C5; deployment requirement 1). The
// API is on the app's own origin (`/api`): a request passes when its host is the platform's and
// it either carries the platform's Origin (POSTs) or no Origin with Sec-Fetch-Site: same-origin
// (same-origin GETs). An XSS on the institute app must not be able to use a platform session.

const PLATFORM = 'https://platform.jantrik.com.bd';
const env: PlatformOriginEnv = {
  NODE_ENV: 'production',
  DEV_LAN: false,
  PLATFORM_ORIGINS: [PLATFORM],
};
const lanDev: PlatformOriginEnv = { ...env, NODE_ENV: 'development', DEV_LAN: true };

const req = (host: string | undefined, origin?: string, secFetchSite?: string) => ({
  host,
  origin,
  secFetchSite,
});

describe('isPlatformRequest', () => {
  it("accepts the platform's own Origin on the platform's host (a POST)", () => {
    expect(isPlatformRequest(req('platform.jantrik.com.bd', PLATFORM, 'same-origin'), env)).toBe(
      true,
    );
    // The host as a browser may write it (case) is still the platform's.
    expect(isPlatformRequest(req('Platform.Jantrik.com.bd', PLATFORM), env)).toBe(true);
  });

  it('accepts no Origin with Sec-Fetch-Site: same-origin on the platform host (a GET)', () => {
    expect(isPlatformRequest(req('platform.jantrik.com.bd', undefined, 'same-origin'), env)).toBe(
      true,
    );
  });

  it.each([
    ['another site', 'https://elsewhere.example'],
    ['"null" (a page with no-referrer, sandboxed frames, file://)', 'null'],
    ['an empty Origin', ''],
    ["the institute app's origin", 'https://app.jantrik.com.bd'],
    ['the same host over http', 'http://platform.jantrik.com.bd'],
    ['a longer host', 'https://platform.jantrik.com.bd.evil.example'],
    ['another port', 'https://platform.jantrik.com.bd:8443'],
    ['a path after the origin', 'https://platform.jantrik.com.bd/'],
    ['a LAN origin (production)', 'http://192.168.0.200:3000'],
  ])('refuses %s on the platform host', (_case, origin) => {
    expect(isPlatformRequest(req('platform.jantrik.com.bd', origin, 'same-origin'), env)).toBe(
      false,
    );
  });

  it.each([
    ['same-site', 'same-site'],
    ['cross-site', 'cross-site'],
    ['none (typed or bookmarked)', 'none'],
    ['no Sec-Fetch-Site (an old browser, a script)', undefined],
  ])('refuses no Origin with %s', (_case, site) => {
    expect(isPlatformRequest(req('platform.jantrik.com.bd', undefined, site), env)).toBe(false);
  });

  it.each([
    ["the institute app's host", 'app.jantrik.com.bd'],
    ['the API host of old', 'api.jantrik.com.bd'],
    ['a host that only starts like the platform', 'platform.jantrik.com.bd.evil.example'],
    ['the platform host with another port', 'platform.jantrik.com.bd:8443'],
    ['no host', undefined],
    ['an empty host', ''],
  ])("refuses %s, even with the platform's Origin", (_case, host) => {
    expect(isPlatformRequest(req(host, PLATFORM, 'same-origin'), env)).toBe(false);
    expect(isPlatformRequest(req(host, undefined, 'same-origin'), env)).toBe(false);
  });

  it("an Origin must be the listed origin of the request's own host", () => {
    const two: PlatformOriginEnv = {
      ...env,
      PLATFORM_ORIGINS: [PLATFORM, 'https://admin.jantrik.com.bd'],
    };
    expect(isPlatformRequest(req('admin.jantrik.com.bd', 'https://admin.jantrik.com.bd'), two)).toBe(
      true,
    );
    expect(isPlatformRequest(req('admin.jantrik.com.bd', PLATFORM), two)).toBe(false);
  });

  it('development through the rewrite: localhost:3000 with Fetch Metadata', () => {
    const dev: PlatformOriginEnv = {
      NODE_ENV: 'development',
      DEV_LAN: false,
      PLATFORM_ORIGINS: ['http://localhost:3000'],
    };
    expect(isPlatformRequest(req('localhost:3000', 'http://localhost:3000'), dev)).toBe(true);
    expect(isPlatformRequest(req('localhost:3000', undefined, 'same-origin'), dev)).toBe(true);
    expect(isPlatformRequest(req('localhost:3000', undefined, undefined), dev)).toBe(false);
    // The API's own port is not the platform's host.
    expect(isPlatformRequest(req('localhost:4000', 'http://localhost:3000'), dev)).toBe(false);
  });

  describe('DEV_LAN (development only): a phone on the Wi-Fi, plain http', () => {
    const host = '192.168.0.200:3000';
    const own = 'http://192.168.0.200:3000';

    it('accepts the LAN host with its own Origin, or with neither header', () => {
      expect(isPlatformRequest(req(host, own), lanDev)).toBe(true);
      // Plain http to a LAN address carries no Fetch Metadata, and a GET no Origin.
      expect(isPlatformRequest(req(host, undefined, undefined), lanDev)).toBe(true);
      expect(isPlatformRequest(req(host, undefined, 'same-origin'), lanDev)).toBe(true);
    });

    it('refuses another Origin, another site, another port and a public host', () => {
      expect(isPlatformRequest(req(host, 'http://192.168.0.201:3000'), lanDev)).toBe(false);
      expect(isPlatformRequest(req(host, 'null'), lanDev)).toBe(false);
      expect(isPlatformRequest(req(host, undefined, 'cross-site'), lanDev)).toBe(false);
      expect(isPlatformRequest(req('192.168.0.200:4000', undefined, undefined), lanDev)).toBe(
        false,
      );
      expect(isPlatformRequest(req('8.8.8.8:3000', undefined, undefined), lanDev)).toBe(false);
      // A login or a path smuggled into the host header is no LAN host.
      for (const odd of ['evil.example@192.168.0.200:3000', '192.168.0.200:3000/x']) {
        expect(isPlatformRequest(req(odd, undefined, undefined), lanDev), odd).toBe(false);
      }
    });

    it('never outside development, or without DEV_LAN', () => {
      for (const e of [
        { ...lanDev, DEV_LAN: false },
        { ...lanDev, NODE_ENV: 'test' },
        { ...lanDev, NODE_ENV: 'production' },
      ]) {
        expect(isPlatformRequest(req(host, own), e)).toBe(false);
        expect(isPlatformRequest(req(host, undefined, undefined), e)).toBe(false);
      }
    });
  });
});
