import type { Role } from '@jantrik/shared';

/**
 * The whole bin is an owner's or an admin's; anyone else the bin lets in (a teacher, the owner's
 * decision of 20 Dec 2026) sees only what they deleted, titled "Items you deleted". Its own file:
 * the sidebar's label (lib/nav-label.ts) runs on every page and must not load the bin's helpers.
 */
export const binSeesAll = (roles: readonly Role[]): boolean =>
  roles.includes('OWNER') || roles.includes('ADMIN');
