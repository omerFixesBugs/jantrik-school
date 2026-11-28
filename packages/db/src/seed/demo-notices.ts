import {
  addDays,
  broadcastProblems,
  formatDate,
  isoWeekday,
  toBanglaDigits,
  todayIn,
} from '@jantrik/shared';
import type { NoticeAudience } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { DEMO_TZ, dhakaAt, later, seedDay, staffUser, type DemoContext } from './demo-common.js';

/** The instant after a notice's last day on the board (as the web form sends it, P6). */
const afterDay = (day: string) => dhakaAt(addDays(day, 1), '00:00');

/** The first Saturday at least `days` after `day` (a school day; Fridays are off). */
function saturdayAfter(day: string, days: number): string {
  let d = addDays(day, days);
  while (isoWeekday(d) !== 6) d = addDays(d, 1);
  return d;
}

interface DemoNotice {
  title: string;
  body: string;
  audience: NoticeAudience;
  /** Class codes (whole classes) the guardians part is narrowed to. */
  classes?: string[];
  pinned?: boolean;
  createdBy: string;
  createdAt: Date;
  /** Published (by `createdBy`) at this time; none for a draft. */
  publishAt?: Date;
  /** The instant it leaves the board (`afterDay(last day)`). */
  expiresAt?: Date;
  withdrawn?: { at: Date; reason: string };
}

async function createNotice(tx: TenantTx, tenantId: string, n: DemoNotice): Promise<string> {
  const row = await tx.notice.create({
    data: {
      tenantId,
      title: n.title,
      body: n.body,
      audience: n.audience,
      status: n.withdrawn ? 'WITHDRAWN' : n.publishAt ? 'PUBLISHED' : 'DRAFT',
      publishAt: n.publishAt ?? null,
      expiresAt: n.expiresAt ?? null,
      pinned: n.pinned ?? false,
      createdById: n.createdBy,
      publishedById: n.publishAt ? n.createdBy : null,
      withdrawnById: n.withdrawn ? n.createdBy : null,
      withdrawnAt: n.withdrawn?.at ?? null,
      withdrawnReason: n.withdrawn?.reason ?? null,
      createdAt: n.createdAt,
    },
    select: { id: true },
  });
  for (const code of n.classes ?? []) {
    const level = await tx.classLevel.findFirstOrThrow({ where: { code } });
    await tx.noticeTarget.create({
      data: { tenantId, noticeId: row.id, classLevelId: level.id, sectionId: null },
    });
  }
  return row.id;
}

/**
 * Shapla's notices (sprint 1 P6a, docs/notices.md), one in each state the manage page shows: a
 * class 9 guardians' notice on the board, a draft, one scheduled three days ahead, an expired one
 * and a withdrawn one. None is on a staff member's board: the end-to-end suite checks the staff
 * dashboard's touch targets and layout with the board as it leaves it. The scheduled notice is
 * timed by the real clock (as every visibility check is), never the suite's fixed day, so it is
 * still ahead while the suite runs.
 *
 * And an SMS broadcast to class 9's primary guardians made from that notice (P6b), left a DRAFT:
 * never previewed, scheduled or sent, so no job and no SMS row exists for it.
 */
export async function seedShaplaNotices(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<{ notices: number; broadcasts: number }> {
  const { tenantId } = ctx;
  const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const day = seedDay(year);
  const y = day.slice(0, 4);
  const owner = staffUser(ctx, '01711000001');
  const admin = staffUser(ctx, '01711000003');
  const meeting = saturdayAfter(day, 5);
  const meetingBn = formatDate(`${meeting}T04:00:00Z`, 'bn', 'full');

  const meetingNotice: DemoNotice = {
    title: 'নবম শ্রেণির অভিভাবক সভা',
    body:
      `আগামী ${meetingBn} সকাল ১০টায় বিদ্যালয়ের হলরুমে নবম শ্রেণির অভিভাবক সভা হবে। ` +
      'বার্ষিক পরীক্ষার প্রস্তুতি আর আগামী বছরের এসএসসি রেজিস্ট্রেশন নিয়ে কথা হবে।\n' +
      'অনুগ্রহ করে সময়মতো উপস্থিত থাকুন।',
    audience: 'GUARDIANS',
    classes: ['CLASS_9'],
    createdBy: admin,
    createdAt: dhakaAt(addDays(day, -1), '09:40'),
    publishAt: dhakaAt(addDays(day, -1), '10:00'),
    expiresAt: afterDay(meeting),
  };
  const meetingId = await createNotice(tx, tenantId, meetingNotice);

  // Three days ahead by the real clock, at 08:00 Dhaka.
  const soon = addDays(todayIn(DEMO_TZ, new Date()), 3);
  const notices: DemoNotice[] = [
    {
      title: 'শীতকালীন ছুটির নোটিশ',
      body:
        `২৫ থেকে ৩১ ডিসেম্বর ${toBanglaDigits(y)} পর্যন্ত বিদ্যালয় বন্ধ থাকবে। ` +
        'নতুন শিক্ষাবর্ষের ক্লাস শুরুর তারিখ পরে জানানো হবে।',
      audience: 'ALL',
      createdBy: owner,
      createdAt: dhakaAt(addDays(day, -1), '15:10'),
    },
    {
      title: 'বার্ষিক ক্রীড়া প্রতিযোগিতা',
      body:
        'বার্ষিক ক্রীড়া প্রতিযোগিতা ডিসেম্বরের প্রথম সপ্তাহে বিদ্যালয়ের মাঠে হবে। ' +
        'অংশ নিতে শ্রেণিশিক্ষকের কাছে নাম দাও।\nবিস্তারিত সময়সূচি পরে জানানো হবে।',
      audience: 'ALL',
      pinned: true,
      createdBy: admin,
      createdAt: dhakaAt(addDays(day, -2), '12:30'),
      publishAt: dhakaAt(soon, '08:00'),
    },
    {
      title: 'অর্ধবার্ষিক পরীক্ষার রুটিন',
      body:
        'অর্ধবার্ষিক পরীক্ষা ১ জুন থেকে ১৫ জুন পর্যন্ত চলবে। ' +
        'রুটিন বিদ্যালয়ের নোটিশ বোর্ডে টাঙানো আছে; প্রতিদিন পরীক্ষা শুরু সকাল ১০টায়।',
      audience: 'ALL',
      createdBy: admin,
      createdAt: dhakaAt(`${y}-05-20`, '08:45'),
      publishAt: dhakaAt(`${y}-05-20`, '09:00'),
      expiresAt: afterDay(`${y}-06-15`),
    },
    {
      title: 'শিক্ষক প্রশিক্ষণ কর্মশালা',
      body: 'সব শিক্ষকের জন্য সৃজনশীল প্রশ্নপত্র তৈরি নিয়ে এক দিনের কর্মশালা হবে। স্থান: শিক্ষক মিলনায়তন।',
      audience: 'STAFF',
      createdBy: owner,
      createdAt: dhakaAt(addDays(day, -9), '10:30'),
      publishAt: dhakaAt(addDays(day, -9), '11:00'),
      withdrawn: {
        at: dhakaAt(addDays(day, -6), '12:15'),
        reason: 'প্রশিক্ষকের সময় না মেলায় কর্মশালা স্থগিত; নতুন তারিখ পরে জানানো হবে।',
      },
    },
  ];
  for (const n of notices) await createNotice(tx, tenantId, n);

  // The SMS the composer starts from that notice (the institute's name, a colon, the title).
  const tenant = await tx.tenant.findFirstOrThrow({ select: { name: true } });
  const body = `${tenant.name}: নবম শ্রেণির অভিভাবক সভা ${formatDate(`${meeting}T04:00:00Z`, 'bn', 'long')} সকাল ১০টায়, বিদ্যালয়ের হলরুমে। অবশ্যই আসবেন।`;
  if (broadcastProblems(body).length > 0) throw new Error('Demo seed: the broadcast is too long');
  const class9 = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_9' } });
  const broadcast = await tx.smsBroadcast.create({
    data: {
      tenantId,
      body,
      noticeId: meetingId,
      recipients: 'PRIMARY_GUARDIANS',
      status: 'DRAFT',
      createdById: admin,
      createdAt: later(meetingNotice.publishAt!, 6),
    },
    select: { id: true },
  });
  await tx.smsBroadcastTarget.create({
    data: { tenantId, broadcastId: broadcast.id, classLevelId: class9.id, sectionId: null },
  });
  return { notices: notices.length + 1, broadcasts: 1 };
}

/**
 * Alo's board (P6a): a pinned notice for everyone (staff and guardians) and one for the HSC 1st
 * year guardians, both live. Alo's dashboards are not checked for touch targets by the suite.
 */
export async function seedAloNotices(tx: TenantTx, ctx: DemoContext): Promise<{ notices: number }> {
  const { tenantId } = ctx;
  const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const day = seedDay(year);
  const owner = staffUser(ctx, '01511000001');
  const test = saturdayAfter(day, 3);
  const meeting = saturdayAfter(day, 8);
  const notices: DemoNotice[] = [
    {
      title: 'মডেল টেস্ট ২-এর রুটিন',
      body:
        `এসএসসি ব্যাচ A-র মডেল টেস্ট ২ শুরু হবে ${formatDate(`${test}T04:00:00Z`, 'bn', 'full')}, বিকেল ৪টায়। ` +
        'গণিত আর পদার্থবিজ্ঞানের সিলেবাস শিক্ষকের কাছ থেকে নিয়ে নাও।',
      audience: 'ALL',
      pinned: true,
      createdBy: owner,
      createdAt: dhakaAt(addDays(day, -2), '17:40'),
      publishAt: dhakaAt(addDays(day, -2), '18:00'),
    },
    {
      title: 'এইচএসসি ব্যাচের অভিভাবক সভা',
      body:
        `${formatDate(`${meeting}T04:00:00Z`, 'bn', 'full')} সন্ধ্যা ৬টায় এইচএসসি ১ম বর্ষের অভিভাবকদের সভা। ` +
        'বার্ষিক পরীক্ষার ফল আর ২য় বর্ষের ক্লাসের সময় নিয়ে আলোচনা হবে।',
      audience: 'GUARDIANS',
      classes: ['HSC_1'],
      createdBy: owner,
      createdAt: dhakaAt(addDays(day, -1), '16:50'),
      publishAt: dhakaAt(addDays(day, -1), '17:00'),
      expiresAt: afterDay(meeting),
    },
  ];
  for (const n of notices) await createNotice(tx, tenantId, n);
  return { notices: notices.length };
}
