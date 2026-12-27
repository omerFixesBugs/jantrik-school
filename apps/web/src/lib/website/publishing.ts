import type { WebsitePublishingState, WebsitePublishingView } from '@jantrik/shared';

/*
 * The website's publishing card (phase 2b, P2-8c.28 to .33): what the state says and what the
 * buttons allow. The API refuses the same cases (NOTHING_TO_PUBLISH, SITE_TOO_BIG,
 * PUBLISHES_TODAY_FULL, NOT_PUBLISHED, 403 for an ADMIN); the card says them before a press.
 */

/** Why "Publish" is off, or null when it can be pressed. */
export type PublishBlock = 'notOwner' | 'nothing' | 'tooBig' | 'todayFull';

export function publishBlock(view: WebsitePublishingView, isOwner: boolean): PublishBlock | null {
  if (!isOwner) return 'notOwner';
  // After OFFLINE the same content may be published again: that puts the site back.
  if (view.state === 'PUBLISHED' && !view.draftChanged) return 'nothing';
  if (view.draftBytes > view.maxBytes) return 'tooBig';
  if (view.today >= view.maxPerDay) return 'todayFull';
  return null;
}

/** "Take offline" is offered only to the OWNER, only while published. */
export const offersTakeOffline = (view: WebsitePublishingView, isOwner: boolean): boolean =>
  isOwner && view.state === 'PUBLISHED';

/** "Take offline" can be pressed now (the daily cap counts it too). */
export const canTakeOffline = (view: WebsitePublishingView, isOwner: boolean): boolean =>
  offersTakeOffline(view, isOwner) && view.today < view.maxPerDay;

/**
 * The state line: the state's own words, and whether to add "the draft has changes not yet
 * published" (never when nothing was ever published: everything is still to publish).
 */
export function publishingSummary(view: WebsitePublishingView): {
  state: WebsitePublishingState;
  changed: boolean;
} {
  return { state: view.state, changed: view.state !== 'NEVER' && view.draftChanged };
}

/** A size in megabytes with one decimal, rounded up (at least 0.1): 1 234 567 bytes → 1.3. */
export const megabytes = (bytes: number): number => Math.max(0.1, Math.ceil(bytes / 100_000) / 10);

/** The draft's size against the cap: near from 80 %, over past it. */
export function sizeLevel(bytes: number, max: number): 'ok' | 'near' | 'over' {
  if (bytes > max) return 'over';
  if (bytes >= max * 0.8) return 'near';
  return 'ok';
}

/** The preview's version (`?version=published`), the draft otherwise. */
export type PreviewVersion = 'draft' | 'published';
export const previewVersion = (value: string | null): PreviewVersion =>
  value === 'published' ? 'published' : 'draft';
