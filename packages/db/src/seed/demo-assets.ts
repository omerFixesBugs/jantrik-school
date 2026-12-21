import {
  DEFAULT_ASSET_CATEGORIES,
  addDays,
  assetTag,
  dateToDb,
  type AssetCondition,
  type AssetStatus,
  type IsoDate,
} from '@jantrik/shared';
import type { TenantTx } from '../tenancy/context.js';
import { dhakaAt, seedDay, staffUser, type DemoContext } from './demo-common.js';

// The asset register's demo data (phase 2 item 6, docs/assets.md): Shapla's categories, four
// locations, 21 assets (A-000001 … A-000021, the counter at 21) and a few log entries: a service,
// an inspection, a note, a change (a fan put in the store, broken), a problem closed with what was
// done, and one problem still open (a lab computer). The office printer's service is due within
// the week.

export interface AssetSeedResult {
  assets: number;
  locations: number;
  entries: number;
}

const LOCATIONS: { nameBn: string; nameEn: string }[] = [
  { nameBn: 'অফিস কক্ষ', nameEn: 'Office' },
  { nameBn: 'কম্পিউটার ল্যাব', nameEn: 'Computer lab' },
  { nameBn: 'বিজ্ঞান ল্যাব', nameEn: 'Science lab' },
  { nameBn: 'স্টোর রুম', nameEn: 'Store room' },
];

interface Item {
  name: string;
  /** The category's English name. */
  category: string;
  /** The location's English name. */
  location: string;
  brandModel?: string;
  serialNo?: string;
  /** Days before the seed day it came. */
  cameDaysAgo?: number;
  /** Who looks after it (a demo phone). */
  custodian?: string;
  condition?: AssetCondition;
  status?: AssetStatus;
  /** Days after the seed day the next service is. */
  serviceInDays?: number;
}

const OWNER = '01711000001';
const NASRIN = '01711000002';
const SHARMIN = '01911000999';

const ITEMS: Item[] = [
  { name: 'স্টিলের আলমারি', category: 'Furniture', location: 'Office', custodian: OWNER },
  { name: 'স্টিলের আলমারি', category: 'Furniture', location: 'Office', custodian: OWNER },
  { name: 'অফিস টেবিল', category: 'Furniture', location: 'Office' },
  { name: 'অফিস চেয়ার', category: 'Furniture', location: 'Office', condition: 'FAIR' },
  { name: 'অফিস চেয়ার', category: 'Furniture', location: 'Office' },
  {
    name: 'লেজার প্রিন্টার',
    category: 'Electronics',
    location: 'Office',
    brandModel: 'HP LaserJet Pro M404dn',
    serialNo: 'PHBQ7K21LX',
    cameDaysAgo: 400,
    custodian: OWNER,
    serviceInDays: 5,
  },
  ...[1, 2, 3, 4, 5].map((n): Item => ({
    name: 'ডেস্কটপ কম্পিউটার',
    category: 'Computers and IT',
    location: 'Computer lab',
    brandModel: 'Dell OptiPlex 3000',
    serialNo: `DL3K-${String(n).padStart(3, '0')}`,
    cameDaysAgo: 300,
    custodian: NASRIN,
    condition: n === 3 ? 'FAIR' : 'GOOD',
  })),
  {
    name: 'মাল্টিমিডিয়া প্রজেক্টর',
    category: 'Electronics',
    location: 'Computer lab',
    brandModel: 'Epson EB-X51',
    serialNo: 'X51-88420',
    cameDaysAgo: 500,
    custodian: NASRIN,
    serviceInDays: 90,
  },
  { name: 'ইউপিএস', category: 'Computers and IT', location: 'Computer lab', custodian: NASRIN },
  { name: 'মাইক্রোস্কোপ', category: 'Lab equipment', location: 'Science lab', custodian: SHARMIN },
  { name: 'মাইক্রোস্কোপ', category: 'Lab equipment', location: 'Science lab', custodian: SHARMIN },
  { name: 'ল্যাবের টেবিল', category: 'Furniture', location: 'Science lab' },
  {
    name: 'অগ্নিনির্বাপক যন্ত্র',
    category: 'Other',
    location: 'Science lab',
    serviceInDays: 120,
  },
  { name: 'ফুটবল', category: 'Sports', location: 'Store room', status: 'IN_STORE' },
  { name: 'ফুটবল', category: 'Sports', location: 'Store room', status: 'IN_STORE' },
  { name: 'ক্রিকেট সেট', category: 'Sports', location: 'Store room', status: 'IN_STORE' },
  {
    name: 'সিলিং ফ্যান',
    category: 'Electronics',
    location: 'Store room',
    condition: 'BROKEN',
    status: 'IN_STORE',
  },
];

export async function seedShaplaAssets(tx: TenantTx, ctx: DemoContext): Promise<AssetSeedResult> {
  const tenantId = ctx.tenantId;
  const owner = staffUser(ctx, OWNER);
  const admin = staffUser(ctx, '01711000003');
  const nasrin = staffUser(ctx, NASRIN);
  const year = await tx.academicYear.findFirstOrThrow({
    where: { isCurrent: true },
    select: { startDate: true, endDate: true },
  });
  const today = seedDay(year);
  const at = (day: IsoDate, time = '11:00') => dhakaAt(day, time);
  const since = addDays(today, -90);

  await tx.assetCategory.createMany({
    data: DEFAULT_ASSET_CATEGORIES.map((c, i) => ({ tenantId, ...c, sortOrder: i })),
  });
  await tx.assetLocation.createMany({
    data: LOCATIONS.map((l, i) => ({ tenantId, ...l, sortOrder: i })),
  });
  const categories = new Map(
    (await tx.assetCategory.findMany({ select: { id: true, nameEn: true } })).map((c) => [
      c.nameEn,
      c.id,
    ]),
  );
  const locations = new Map(
    (await tx.assetLocation.findMany({ select: { id: true, nameEn: true } })).map((l) => [
      l.nameEn,
      l.id,
    ]),
  );

  const ids: string[] = [];
  for (const [i, item] of ITEMS.entries()) {
    const a = await tx.asset.create({
      data: {
        tenantId,
        tagCode: assetTag('A', i + 1),
        name: item.name,
        categoryId: categories.get(item.category) ?? null,
        locationId: locations.get(item.location) ?? null,
        brandModel: item.brandModel ?? null,
        serialNo: item.serialNo ?? null,
        acquiredOn: item.cameDaysAgo ? dateToDb(addDays(today, -item.cameDaysAgo)) : null,
        custodianUserId: item.custodian ? staffUser(ctx, item.custodian) : null,
        condition: item.condition ?? 'GOOD',
        // The fan was in use until the change below put it in the store.
        status: item.status ?? 'IN_USE',
        nextServiceOn:
          item.serviceInDays === undefined ? null : dateToDb(addDays(today, item.serviceInDays)),
        createdById: owner,
        createdAt: at(since, '10:00'),
      },
      select: { id: true },
    });
    ids.push(a.id);
  }
  await tx.assetSettings.create({ data: { tenantId, lastTagNo: ITEMS.length } });

  const asset = (tag: number) => ids[tag - 1]!;
  const entry = (
    tag: number,
    kind: 'NOTE' | 'PROBLEM' | 'INSPECTION' | 'SERVICE' | 'REPAIR',
    daysAgo: number,
    by: string,
    note: string,
  ) =>
    tx.assetLogEntry.create({
      data: {
        tenantId,
        assetId: asset(tag),
        kind,
        happenedOn: dateToDb(addDays(today, -daysAgo)),
        byUserId: by,
        note,
        createdAt: at(addDays(today, -daysAgo)),
      },
      select: { id: true },
    });

  await entry(1, 'NOTE', 45, owner, 'চাবি অফিস সহকারীর কাছে থাকে।');
  await entry(6, 'SERVICE', 50, admin, 'টোনার বদলানো ও পরিষ্কার করা হয়েছে।');
  await entry(14, 'INSPECTION', 10, admin, 'লেন্স পরিষ্কার, ঠিকমতো কাজ করছে।');
  // The projector's problem, closed with what was done.
  const flicker = await entry(12, 'PROBLEM', 30, nasrin, 'ছবি কাঁপছে।');
  await tx.assetLogEntry.update({
    where: { id: flicker.id },
    data: { closedAt: at(addDays(today, -25), '12:00'), closedById: admin },
  });
  await tx.assetLogEntry.create({
    data: {
      tenantId,
      assetId: asset(12),
      kind: 'RESOLVED',
      happenedOn: dateToDb(addDays(today, -25)),
      byUserId: admin,
      note: 'ভিজিএ কেবল বদলানো হয়েছে।',
      problemId: flicker.id,
      createdAt: at(addDays(today, -25), '12:00'),
    },
  });
  // The fan stopped and went to the store.
  await tx.assetLogEntry.create({
    data: {
      tenantId,
      assetId: asset(21),
      kind: 'CHANGE',
      happenedOn: dateToDb(addDays(today, -20)),
      byUserId: admin,
      changes: {
        location: {
          from: locations.get('Office') ?? null,
          to: locations.get('Store room') ?? null,
        },
        condition: { from: 'GOOD', to: 'BROKEN' },
        status: { from: 'IN_USE', to: 'IN_STORE' },
      },
      createdAt: at(addDays(today, -20)),
    },
  });
  // Still open: a lab computer that does not start.
  await entry(9, 'PROBLEM', 2, nasrin, 'চালু হচ্ছে না; পাওয়ারের বাতি জ্বলে না।');

  return { assets: ITEMS.length, locations: LOCATIONS.length, entries: 7 };
}
