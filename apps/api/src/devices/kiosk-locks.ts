import type { Redis } from 'ioredis';

/**
 * A kiosk login's lock (phase 2 item 9c, P2-9.18): 30 unknown cards in 10 minutes from one login
 * lock it for 10 minutes (its operator pause, KioskService). Each lock is kept a day in a hash per
 * institute, login id → `{deviceId, at}`, for the devices screen's KIOSK_LOCKED alert (the
 * existing alert path: no queue, no SMS).
 */
export const kioskLocksKey = (tenantId: string) => `kiosk:locks:${tenantId}`;
/** The lock itself: KioskService's operator pause for a kiosk login. */
export const kioskLoginLockKey = (tenantId: string, credentialId: string) =>
  `rl:kiosk-pause-login:${tenantId}:${credentialId}`;
/** A lock is shown this long after it began. */
export const KIOSK_LOCK_ALERT_SEC = 24 * 3600;

export interface KioskLock {
  credentialId: string;
  deviceId: string;
  at: Date;
}

/** Records a lock that began now (a newer lock of the same login replaces it). */
export async function recordKioskLock(redis: Redis, tenantId: string, lock: KioskLock) {
  const key = kioskLocksKey(tenantId);
  await redis
    .multi()
    .hset(
      key,
      lock.credentialId,
      JSON.stringify({ deviceId: lock.deviceId, at: lock.at.toISOString() }),
    )
    .expire(key, KIOSK_LOCK_ALERT_SEC)
    .exec();
}

/** The institute's locks of the last day, newest first. */
export async function recentKioskLocks(
  redis: Redis,
  tenantId: string,
  now: Date,
): Promise<KioskLock[]> {
  const all = await redis.hgetall(kioskLocksKey(tenantId));
  const from = now.getTime() - KIOSK_LOCK_ALERT_SEC * 1000;
  const out: KioskLock[] = [];
  for (const [credentialId, raw] of Object.entries(all)) {
    try {
      const v = JSON.parse(raw) as { deviceId?: unknown; at?: unknown };
      const at = typeof v.at === 'string' ? new Date(v.at) : null;
      if (typeof v.deviceId !== 'string' || !at || Number.isNaN(at.getTime())) continue;
      if (at.getTime() < from) continue;
      out.push({ credentialId, deviceId: v.deviceId, at });
    } catch {
      // Not ours: skipped.
    }
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}
