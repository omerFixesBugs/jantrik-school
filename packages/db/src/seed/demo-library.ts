import {
  DEFAULT_LIBRARY_CATEGORIES,
  accessionNumber,
  addDays,
  dateToDb,
  type IsoDate,
} from '@jantrik/shared';
import type { TenantTx } from '../tenancy/context.js';
import { dhakaAt, seedDay, staffUser, type DemoContext } from './demo-common.js';

// The library's demo data (phase 2 item 4, docs/library.md): Shapla's categories, fifteen titles
// with two copies each (L-000001 … L-000030, the counter at 30), and a few loans: one out to
// Tasnim (class 6 ক roll 1), one to Nasrin, one late (class 6 ক roll 2, issued 20 days before the
// seed day), and one returned for the history. Nasrin keeps the library.

export interface LibrarySeedResult {
  titles: number;
  copies: number;
  loans: number;
}

/** [title, authors, category (its English name), shelf] */
const TITLES: [string, string | null, string, string][] = [
  ['আম আঁটির ভেঁপু', 'বিভূতিভূষণ বন্দ্যোপাধ্যায়', 'Stories and novels', 'ক-১'],
  ['ঠাকুরমার ঝুলি', 'দক্ষিণারঞ্জন মিত্র মজুমদার', "Children's books", 'ক-২'],
  ['সঞ্চয়িতা', 'রবীন্দ্রনাথ ঠাকুর', 'Poetry', 'খ-১'],
  ['অগ্নিবীণা', 'কাজী নজরুল ইসলাম', 'Poetry', 'খ-১'],
  ['চাঁদের পাহাড়', 'বিভূতিভূষণ বন্দ্যোপাধ্যায়', 'Stories and novels', 'ক-১'],
  ['দীপু নাম্বার টু', 'মুহম্মদ জাফর ইকবাল', "Children's books", 'ক-২'],
  ['আমার বন্ধু রাশেদ', 'মুহম্মদ জাফর ইকবাল', "Children's books", 'ক-২'],
  ['অসমাপ্ত আত্মজীবনী', 'শেখ মুজিবুর রহমান', 'Biography', 'গ-১'],
  ['বাংলাদেশের ইতিহাস', null, 'History', 'গ-২'],
  ['বিজ্ঞানের মজার কথা', null, 'Science', 'গ-৩'],
  ['বাংলা একাডেমি ব্যবহারিক বাংলা অভিধান', 'বাংলা একাডেমি', 'Dictionaries and reference', 'ঘ-১'],
  ['গণিত: ষষ্ঠ শ্রেণি', 'জাতীয় শিক্ষাক্রম ও পাঠ্যপুস্তক বোর্ড', 'Textbooks', 'ঘ-২'],
  ['English for Today: Class 6', 'NCTB', 'Textbooks', 'ঘ-২'],
  ['The Old Man and the Sea', 'Ernest Hemingway', 'Stories and novels', 'ঙ-১'],
  ['ছোটদের সীরাত', null, 'Religion', 'গ-৪'],
];

export async function seedShaplaLibrary(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<LibrarySeedResult> {
  const tenantId = ctx.tenantId;
  const owner = staffUser(ctx, '01711000001');
  const nasrin = staffUser(ctx, '01711000002');
  const year = await tx.academicYear.findFirstOrThrow({
    where: { isCurrent: true },
    select: { startDate: true, endDate: true },
  });
  const today = seedDay(year);
  const at = (day: IsoDate) => dhakaAt(day, '10:30');

  await tx.libraryCategory.createMany({
    data: DEFAULT_LIBRARY_CATEGORIES.map((c, i) => ({ tenantId, ...c, sortOrder: i })),
  });
  const categories = new Map(
    (await tx.libraryCategory.findMany({ select: { id: true, nameEn: true } })).map((c) => [
      c.nameEn,
      c.id,
    ]),
  );
  await tx.libraryKeeper.create({
    data: { tenantId, userId: nasrin, addedById: owner, addedAt: at(addDays(today, -40)) },
  });

  let n = 0;
  const copies: { id: string; titleId: string; accessionNo: string }[] = [];
  for (const [title, authors, category, shelf] of TITLES) {
    const t = await tx.libraryTitle.create({
      data: {
        tenantId,
        title,
        authors,
        categoryId: categories.get(category) ?? null,
        language: /[a-z]/i.test(title) ? 'en' : 'bn',
        shelf,
        createdById: owner,
        createdAt: at(addDays(today, -60)),
      },
      select: { id: true },
    });
    for (let i = 0; i < 2; i += 1) {
      n += 1;
      const c = await tx.libraryCopy.create({
        data: {
          tenantId,
          titleId: t.id,
          accessionNo: accessionNumber('L', n),
          createdById: owner,
          stateChangedAt: at(addDays(today, -60)),
        },
        select: { id: true, titleId: true, accessionNo: true },
      });
      copies.push(c);
    }
  }
  await tx.librarySettings.create({
    data: { tenantId, lastAccessionNo: n },
  });

  const student = async (code: string) =>
    (await tx.student.findFirstOrThrow({ where: { studentCode: code }, select: { id: true } })).id;
  const loans: {
    copy: number;
    studentId?: string;
    staffUserId?: string;
    issuedOn: IsoDate;
    days: number;
    returnedOn?: IsoDate;
  }[] = [
    // Returned, for Tasnim's history.
    {
      copy: 2,
      studentId: await student('SHS-2026-0001'),
      issuedOn: addDays(today, -30),
      days: 14,
      returnedOn: addDays(today, -18),
    },
    { copy: 1, studentId: await student('SHS-2026-0001'), issuedOn: addDays(today, -5), days: 14 },
    { copy: 9, staffUserId: nasrin, issuedOn: addDays(today, -10), days: 30 },
    // Late: due six days before the seed day.
    {
      copy: 13,
      studentId: await student('SHS-2026-0102'),
      issuedOn: addDays(today, -20),
      days: 14,
    },
  ];
  for (const l of loans) {
    const copy = copies[l.copy - 1]!;
    await tx.libraryLoan.create({
      data: {
        tenantId,
        copyId: copy.id,
        titleId: copy.titleId,
        studentId: l.studentId ?? null,
        staffUserId: l.staffUserId ?? null,
        issuedOn: dateToDb(l.issuedOn),
        issuedAt: at(l.issuedOn),
        issuedById: nasrin,
        dueOn: dateToDb(addDays(l.issuedOn, l.days)),
        ...(l.returnedOn
          ? {
              closedAt: at(l.returnedOn),
              closedOn: dateToDb(l.returnedOn),
              closedById: nasrin,
              closedAs: 'RETURNED' as const,
            }
          : {}),
      },
    });
    if (!l.returnedOn) {
      await tx.libraryCopy.update({
        where: { id: copy.id },
        data: { state: 'ON_LOAN', stateChangedAt: at(l.issuedOn) },
      });
    }
  }
  return { titles: TITLES.length, copies: n, loans: loans.length };
}
