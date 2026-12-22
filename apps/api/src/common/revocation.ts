/** Redis key marking a session as revoked; checked by JwtAuthGuard on every request. */
export const revokedSessionKey = (sessionId: string) => `revoked:sid:${sessionId}`;

/**
 * Redis key marking a kiosk login (9c) as revoked, by its token's SHA-256: the kiosk guard checks
 * it before the database (which refuses a revoked login on its own too).
 */
export const revokedKioskKey = (tokenHash: string) => `revoked:kiosk:${tokenHash}`;
/** A revoked login's mark lasts a day: by then the tablet has stopped (its page shows "pair again"). */
export const REVOKED_KIOSK_TTL_SEC = 24 * 3600;
