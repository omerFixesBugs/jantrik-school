import { isPrivateLanOrigin } from '../config/dev-lan.js';

/** The settings the platform's origin rule reads (env.ts). */
export interface PlatformOriginEnv {
  NODE_ENV: string;
  DEV_LAN: boolean;
  /** Normalised origins (`new URL(entry).origin`), e.g. `https://platform.jantrik.com.bd`. */
  PLATFORM_ORIGINS: readonly string[];
}

/** What the rule reads from a request. */
export interface PlatformRequestHeaders {
  /**
   * The host the browser asked for: Express's `req.host`, which is the proxy's X-Forwarded-Host
   * when `trust proxy` trusts the sender (Caddy behind TRUST_PROXY=1, Next's rewrite behind
   * TRUST_PROXY=loopback), else the Host header. Both proxies overwrite it; browsers cannot set it.
   */
  host: string | undefined;
  origin: string | undefined;
  secFetchSite: string | undefined;
}

/**
 * Whether a request may call /platform/* (PlatformAuthGuard, plan C, C5; deployment requirement
 * 1). The API is on the platform's own origin (`https://platform.<domain>/api`), so the request's
 * host must be the host of a PLATFORM_ORIGINS entry, and:
 *
 * 1. its Origin is that entry (browsers send Origin on same-origin POSTs), or
 * 2. it has no Origin and `Sec-Fetch-Site: same-origin` (same-origin GETs carry no Origin).
 *
 * Everything else is refused, `Origin: null` included (a platform page must keep the browsers'
 * default referrer policy, docs/platform.md), and so is a request with neither header: an old
 * browser (PC-4: platform admins use current browsers). In development with DEV_LAN only, a
 * private-LAN host on the web's port with its own Origin, or with neither header: plain http to a
 * LAN address carries no Fetch Metadata.
 */
export function isPlatformRequest(req: PlatformRequestHeaders, env: PlatformOriginEnv): boolean {
  const host = (req.host ?? '').trim().toLowerCase();
  if (!host) return false;
  const site = req.secFetchSite?.trim().toLowerCase();
  const own = env.PLATFORM_ORIGINS.find((origin) => new URL(origin).host === host);
  if (own !== undefined) {
    return req.origin !== undefined ? req.origin === own : site === 'same-origin';
  }
  if (env.NODE_ENV !== 'development' || !env.DEV_LAN) return false;
  const lan = `http://${host}`;
  // Exactly a host (no login or path smuggled in through the header), on a private address.
  if (!URL.canParse(lan) || new URL(lan).host !== host || !isPrivateLanOrigin(lan)) return false;
  if (req.origin !== undefined) return req.origin === lan;
  return site === undefined || site === 'same-origin';
}
