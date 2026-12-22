/** React Query keys of the devices screens and the dashboard card: [name, institute, ...params]. */
export const deviceKeys = {
  list: (tenantId?: string) => ['attendance-devices', tenantId] as const,
  alerts: (tenantId?: string) => ['attendance-device-alerts', tenantId] as const,
  punches: (tenantId: string | undefined, flagged: boolean) =>
    ['attendance-device-punches', tenantId, flagged ? 'flagged' : 'all'] as const,
  ips: (tenantId: string | undefined, deviceId: string) =>
    ['attendance-device-ips', tenantId, deviceId] as const,
  people: (tenantId?: string) => ['attendance-device-people', tenantId] as const,
  imports: (tenantId?: string) => ['attendance-device-imports', tenantId] as const,
  collisions: (tenantId?: string) => ['attendance-device-collisions', tenantId] as const,
  stale: (tenantId?: string) => ['attendance-device-stale', tenantId] as const,
  /** The card kiosks' picker (phase 2 item 9b-2). */
  kiosks: (tenantId?: string) => ['attendance-kiosks', tenantId] as const,
  /** A kiosk's tablet logins (phase 2 item 9c). */
  kioskLogins: (tenantId: string | undefined, deviceId: string) =>
    ['attendance-device-kiosk-logins', tenantId, deviceId] as const,
  /** A pairing code's state (used, expired) on the devices screen (9c). */
  kioskPairing: (tenantId: string | undefined, deviceId: string, pairingId: string) =>
    ['attendance-device-kiosk-pairing', tenantId, deviceId, pairingId] as const,
};

/** Alerts are polled this often while the devices screen is visible. */
export const ALERTS_POLL_MS = 30_000;
