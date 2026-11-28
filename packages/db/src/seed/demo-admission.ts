import { createHash } from 'node:crypto';
import {
  admissionMerit,
  applicationNameKey,
  formatApplicationNo,
  normalizeBdPhone,
  toBanglaDigits,
  type AdmissionTestResult,
} from '@jantrik/shared';
import type { AdmissionApplicationStatus, Prisma } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { dhakaAt, staffUser, type DemoContext } from './demo-common.js';

const date = (iso: string) => new Date(`${iso}T00:00:00Z`);
/** "HH:MM" → the TIME column (as AdmissionTestService writes it). */
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

/** Alo's owner runs the admission (OWNER/ADMIN only: docs/admission.md). */
const OWNER = '01511000001';

interface Applicant {
  nameBn: string;
  nameEn: string;
  gender: 'MALE' | 'FEMALE';
  dob: string;
  religion?: 'ISLAM' | 'HINDUISM';
  father: [bn: string, en: string];
  mother: [bn: string, en: string];
  guardian: 'FATHER' | 'MOTHER';
  occupation?: string;
  /** The school they come from. */
  previous: string;
  source: 'ONLINE' | 'STAFF';
  /** Submitted (Dhaka, in the demo year): `MM-DD HH:MM`. */
  at: string;
  /** What the office did before the test (`MM-DD HH:MM`); a reason when taken out. */
  office?: { status: 'SHORTLISTED' | 'REJECTED' | 'WITHDRAWN'; at: string; reason?: string };
  /** The test: marks out of the class's full marks (two decimals at most), or absent. */
  score?: number | 'ABSENT';
  note?: string;
}

// HSC 1st year: the test was held, scored and its merit list published (4 seats, 2 on the
// waitlist): 4 selected (2nd and 3rd tie on marks, the older first), 2 waitlisted, one not
// selected, one below the pass marks, one absent; one rejected by the office before the rolls,
// one withdrawn.
const HSC: Applicant[] = [
  {
    nameBn: 'ফারজানা ইয়াসমিন',
    nameEn: 'Farzana Yasmin',
    gender: 'FEMALE',
    dob: '2010-02-14',
    father: ['আব্দুল মালেক', 'Abdul Malek'],
    mother: ['রাশিদা বেগম', 'Rashida Begum'],
    guardian: 'FATHER',
    occupation: 'চাকরি',
    previous: 'মিরপুর বাংলা উচ্চ বিদ্যালয়',
    source: 'ONLINE',
    at: '10-01 20:15',
    office: { status: 'SHORTLISTED', at: '10-05 11:00' },
    score: 88.5,
  },
  {
    nameBn: 'আবির হাসান',
    nameEn: 'Abir Hasan',
    gender: 'MALE',
    dob: '2010-05-03',
    father: ['মোঃ কামরুল হাসান', 'Md. Kamrul Hasan'],
    mother: ['শিরিন আক্তার', 'Shirin Akter'],
    guardian: 'FATHER',
    occupation: 'ব্যবসা',
    previous: 'রূপনগর সরকারি উচ্চ বিদ্যালয়',
    source: 'STAFF',
    at: '10-02 11:30',
    score: 81,
    note: 'বাবা অফিসে এসে ফরম পূরণ করেছেন।',
  },
  {
    nameBn: 'জুনায়েদ করিম',
    nameEn: 'Junayed Karim',
    gender: 'MALE',
    dob: '2009-11-11',
    father: ['রেজাউল করিম', 'Rezaul Karim'],
    mother: ['নাসিমা খাতুন', 'Nasima Khatun'],
    guardian: 'FATHER',
    previous: 'পল্লবী মডেল স্কুল',
    source: 'ONLINE',
    at: '10-03 09:40',
    office: {
      status: 'REJECTED',
      at: '10-06 12:20',
      reason: 'এসএসসির নম্বরপত্রের কপি দেওয়া হয়নি; দুবার ফোন করেও পাওয়া যায়নি।',
    },
  },
  {
    nameBn: 'নাদিয়া সুলতানা',
    nameEn: 'Nadia Sultana',
    gender: 'FEMALE',
    dob: '2010-01-22',
    father: ['সুলতান আহমেদ', 'Sultan Ahmed'],
    mother: ['ফাতেমা সুলতানা', 'Fatema Sultana'],
    guardian: 'MOTHER',
    occupation: 'শিক্ষকতা',
    previous: 'মিরপুর বাংলা উচ্চ বিদ্যালয়',
    source: 'ONLINE',
    at: '10-04 21:05',
    office: { status: 'SHORTLISTED', at: '10-05 11:02' },
    score: 81,
  },
  {
    nameBn: 'রাকিবুল ইসলাম',
    nameEn: 'Rakibul Islam',
    gender: 'MALE',
    dob: '2010-03-09',
    father: ['নজরুল ইসলাম', 'Nazrul Islam'],
    mother: ['আয়েশা সিদ্দিকা', 'Ayesha Siddika'],
    guardian: 'FATHER',
    previous: 'শাহ আলী একাডেমি',
    source: 'STAFF',
    at: '10-05 12:10',
    score: 76,
  },
  {
    nameBn: 'মৌসুমী ঘোষ',
    nameEn: 'Mousumi Ghosh',
    gender: 'FEMALE',
    dob: '2010-07-19',
    religion: 'HINDUISM',
    father: ['প্রদীপ ঘোষ', 'Prodip Ghosh'],
    mother: ['শিপ্রা ঘোষ', 'Shipra Ghosh'],
    guardian: 'MOTHER',
    previous: 'রূপনগর সরকারি উচ্চ বিদ্যালয়',
    source: 'ONLINE',
    at: '10-06 19:30',
    office: {
      status: 'WITHDRAWN',
      at: '10-10 17:45',
      reason: 'অন্য কোচিং সেন্টারে ভর্তি হয়েছে (মা ফোনে জানিয়েছেন)।',
    },
  },
  {
    nameBn: 'তানিয়া আক্তার',
    nameEn: 'Tania Akter',
    gender: 'FEMALE',
    dob: '2010-04-27',
    father: ['আলমগীর হোসেন', 'Alamgir Hossain'],
    mother: ['মমতাজ বেগম', 'Momtaz Begum'],
    guardian: 'FATHER',
    previous: 'পল্লবী মডেল স্কুল',
    source: 'ONLINE',
    at: '10-07 10:00',
    score: 72,
  },
  {
    nameBn: 'শুভ দাস',
    nameEn: 'Shuvo Das',
    gender: 'MALE',
    dob: '2009-12-30',
    religion: 'HINDUISM',
    father: ['গৌতম দাস', 'Goutam Das'],
    mother: ['রীনা দাস', 'Rina Das'],
    guardian: 'FATHER',
    previous: 'শাহ আলী একাডেমি',
    source: 'STAFF',
    at: '10-08 16:45',
    score: 65.5,
  },
  {
    nameBn: 'ইমরুল কায়েস',
    nameEn: 'Imrul Kayes',
    gender: 'MALE',
    dob: '2010-06-01',
    father: ['কায়েস উদ্দিন', 'Kayes Uddin'],
    mother: ['হাসিনা বেগম', 'Hasina Begum'],
    guardian: 'MOTHER',
    previous: 'মিরপুর বাংলা উচ্চ বিদ্যালয়',
    source: 'ONLINE',
    at: '10-09 22:10',
    score: 55,
  },
  {
    nameBn: 'মেহজাবিন রহমান',
    nameEn: 'Mehjabin Rahman',
    gender: 'FEMALE',
    dob: '2010-08-15',
    father: ['মিজানুর রহমান', 'Mizanur Rahman'],
    mother: ['শাহনাজ রহমান', 'Shahnaz Rahman'],
    guardian: 'FATHER',
    previous: 'রূপনগর সরকারি উচ্চ বিদ্যালয়',
    source: 'ONLINE',
    at: '10-10 08:20',
    score: 35,
  },
  {
    nameBn: 'সিয়াম আহমেদ',
    nameEn: 'Siam Ahmed',
    gender: 'MALE',
    dob: '2010-09-09',
    father: ['জামাল আহমেদ', 'Jamal Ahmed'],
    mother: ['রুবিনা আহমেদ', 'Rubina Ahmed'],
    guardian: 'FATHER',
    previous: 'পল্লবী মডেল স্কুল',
    source: 'STAFF',
    at: '10-11 13:00',
    score: 'ABSENT',
  },
];

// Class 10 (SSC): the form is still open and the test is in December: applications in, some
// shortlisted, no rolls yet (issue them on the test page).
const SSC: Applicant[] = [
  {
    nameBn: 'সাদিকুর রহমান',
    nameEn: 'Sadikur Rahman',
    gender: 'MALE',
    dob: '2011-03-03',
    father: ['হাবিবুর রহমান', 'Habibur Rahman'],
    mother: ['সেলিনা রহমান', 'Selina Rahman'],
    guardian: 'FATHER',
    previous: 'মিরপুর বাংলা উচ্চ বিদ্যালয়',
    source: 'ONLINE',
    at: '10-12 19:20',
  },
  {
    nameBn: 'আফসানা মিমি',
    nameEn: 'Afsana Mimi',
    gender: 'FEMALE',
    dob: '2011-06-21',
    father: ['আফসার উদ্দিন', 'Afsar Uddin'],
    mother: ['জেসমিন আক্তার', 'Jesmin Akter'],
    guardian: 'MOTHER',
    previous: 'শাহ আলী একাডেমি',
    source: 'STAFF',
    at: '10-14 12:40',
    office: { status: 'SHORTLISTED', at: '10-16 10:30' },
  },
  {
    nameBn: 'তাওসিফ আহমেদ',
    nameEn: 'Tausif Ahmed',
    gender: 'MALE',
    dob: '2011-01-28',
    father: ['তৌহিদ আহমেদ', 'Touhid Ahmed'],
    mother: ['নাজমা আহমেদ', 'Nazma Ahmed'],
    guardian: 'FATHER',
    previous: 'পল্লবী মডেল স্কুল',
    source: 'ONLINE',
    at: '10-15 21:50',
  },
  {
    nameBn: 'রিয়া সাহা',
    nameEn: 'Riya Saha',
    gender: 'FEMALE',
    dob: '2011-09-12',
    religion: 'HINDUISM',
    father: ['সুবীর সাহা', 'Subir Saha'],
    mother: ['মিতা সাহা', 'Mita Saha'],
    guardian: 'MOTHER',
    previous: 'রূপনগর সরকারি উচ্চ বিদ্যালয়',
    source: 'ONLINE',
    at: '10-18 18:05',
    office: { status: 'SHORTLISTED', at: '10-20 11:15' },
  },
];

/** What a publish turns a draft outcome into (AdmissionMeritService, P4-E). */
const publishedStatus = (result: AdmissionTestResult): AdmissionApplicationStatus =>
  result === 'SELECTED' ? 'SELECTED' : result === 'WAITLISTED' ? 'WAITLISTED' : 'REJECTED';

/**
 * Alo's admission for its next session (sprint 1 P3/P4, docs/admission.md): one OPEN cycle with
 * the admission test, taking applications from 1 October to 31 December of the demo year. HSC 1st
 * year's test is over: rolls issued (by application number), scores entered, the merit list built
 * and published (version 1), the result SMS not sent. Class 10's test is in December: its
 * applications wait for their rolls. Rows are written as the services write them (the counter's
 * numbers, `admissionMerit`, the publish snapshot and the inputs hash), with no SMS and no job.
 * Nobody is admitted yet: approving a selected applicant makes the student in the new year.
 */
export async function seedAloAdmission(
  tx: TenantTx,
  ctx: DemoContext,
  nextYearId: string,
): Promise<{ applications: number }> {
  const { tenantId } = ctx;
  const owner = staffUser(ctx, OWNER);
  const current = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const next = await tx.academicYear.findUniqueOrThrow({ where: { id: nextYearId } });
  // The window and the test run in the demo year; the cycle admits for the next one.
  const y = current.startDate.getUTCFullYear();
  const at = (mmddhhmm: string) => {
    const [md, hm] = mmddhhmm.split(' ') as [string, string];
    return dhakaAt(`${y}-${md}`, hm);
  };

  const cycle = await tx.admissionCycle.create({
    data: {
      tenantId,
      academicYearId: next.id,
      nameBn: `ভর্তি ${toBanglaDigits(next.name)}: নতুন ব্যাচ`,
      nameEn: `Admission ${next.name}: new batches`,
      status: 'OPEN',
      opensAt: at('10-01 00:00'),
      closesAt: at('12-31 23:59'),
      publicNoteBn: 'ভর্তি পরীক্ষার নম্বরে মেধাতালিকা হবে; ফলাফল এসএমএসে জানানো হবে। আসন সীমিত।',
      publicNoteEn:
        'Places go by the admission test merit list; results are sent by SMS. Seats are limited.',
      requiresTest: true,
      collectPhoto: false,
      meritTieBreak: 'OLDER_FIRST',
      createdBy: owner,
      createdAt: at('09-28 11:00'),
    },
  });

  const level = (code: string) => tx.classLevel.findFirstOrThrow({ where: { code } });
  const venueBn = 'আলো কোচিং সেন্টার, মূল ভবন (৩য় তলা)';
  const venueEn = 'Alo Coaching Centre, main building (3rd floor)';
  // The HSC class takes no more applications once its list is out; Class 10 is still open.
  const hscClass = await tx.admissionCycleClass.create({
    data: {
      tenantId,
      cycleId: cycle.id,
      classLevelId: (await level('HSC_1')).id,
      seats: 4,
      isOpen: false,
      testDate: date(`${y}-10-17`),
      testTime: time('10:00'),
      testVenueBn: venueBn,
      testVenueEn: venueEn,
      fullMarks: 100,
      passMarks: 40,
      selectCount: 4,
      waitlistCount: 2,
      scoresChangedAt: at('10-18 16:30'),
    },
  });
  const sscClass = await tx.admissionCycleClass.create({
    data: {
      tenantId,
      cycleId: cycle.id,
      classLevelId: (await level('CLASS_10')).id,
      seats: 30,
      testDate: date(`${y}-12-12`),
      testTime: time('10:00'),
      testVenueBn: venueBn,
      testVenueEn: venueEn,
      fullMarks: 50,
      passMarks: 20,
      selectCount: 30,
      waitlistCount: 5,
    },
  });

  // Numbered in the order they came in (one counter for the year the cycle admits into).
  const yearNo = next.startDate.getUTCFullYear();
  const all = [
    ...HSC.map((a) => ({ a, cc: hscClass })),
    ...SSC.map((a) => ({ a, cc: sscClass })),
  ].sort((p, q) => p.a.at.localeCompare(q.a.at));
  // HSC rolls: SUBMITTED and SHORTLISTED applications at the time, by number (decision P4-C).
  let nextRoll = 1;
  const rows: {
    id: string;
    testScoreH: number | null;
    testAbsent: boolean;
    dateOfBirth: string;
    submittedAt: Date;
    status: AdmissionApplicationStatus;
    statusReason: string | null;
  }[] = [];
  for (const [i, { a, cc }] of all.entries()) {
    const [row] = await tx.$queryRaw<{ last_no: number }[]>`
      INSERT INTO public.admission_counters (tenant_id, year, last_no, created_at, updated_at)
      VALUES (${tenantId}::uuid, ${yearNo}::smallint, 1, now(), now())
      ON CONFLICT (tenant_id, year)
      DO UPDATE SET last_no = admission_counters.last_no + 1, updated_at = now()
      RETURNING last_no`;
    const phone = normalizeBdPhone(`01555000${String(101 + i)}`)!;
    const status = a.office?.status ?? 'SUBMITTED';
    const rolled = cc.id === hscClass.id && (status === 'SUBMITTED' || status === 'SHORTLISTED');
    const scoreH = rolled && typeof a.score === 'number' ? Math.round(a.score * 100) : null;
    const guardian = a.guardian === 'FATHER' ? a.father : a.mother;
    const submittedAt = at(a.at);
    const created = await tx.admissionApplication.create({
      data: {
        tenantId,
        cycleId: cycle.id,
        cycleClassId: cc.id,
        applicationNo: formatApplicationNo(yearNo, row!.last_no),
        source: a.source,
        nameBn: a.nameBn,
        nameEn: a.nameEn,
        nameKey: applicationNameKey({ nameBn: a.nameBn, nameEn: a.nameEn }),
        dateOfBirth: date(a.dob),
        gender: a.gender,
        religion: a.religion ?? 'ISLAM',
        birthRegistrationNo: `${a.dob.slice(0, 4)}2692513${String(i + 1).padStart(6, '0')}`,
        previousInstitute: a.previous,
        presentAddress: 'মিরপুর, ঢাকা',
        fatherNameBn: a.father[0],
        fatherNameEn: a.father[1],
        motherNameBn: a.mother[0],
        motherNameEn: a.mother[1],
        guardianNameBn: guardian[0],
        guardianNameEn: guardian[1],
        guardianRelation: a.guardian,
        guardianOccupation: a.occupation ?? null,
        phone,
        status,
        statusReason: a.office?.reason ?? null,
        statusBy: a.office ? owner : null,
        statusAt: a.office ? at(a.office.at) : null,
        staffNote: a.note ?? null,
        testRoll: rolled ? nextRoll++ : null,
        testScoreH: scoreH,
        testAbsent: rolled && a.score === 'ABSENT',
        submittedAt,
        createdAt: submittedAt,
      },
      select: { id: true },
    });
    if (rolled) {
      rows.push({
        id: created.id,
        testScoreH: scoreH,
        testAbsent: a.score === 'ABSENT',
        dateOfBirth: a.dob,
        submittedAt,
        status,
        statusReason: a.office?.reason ?? null,
      });
    }
  }

  // The merit list, built (AdmissionMeritService.build): places, outcomes and waitlist positions
  // on the rows, the build time and a hash of what it read; no status changes yet (P4-E).
  const tieBreak = cycle.meritTieBreak;
  const { outcomes } = admissionMerit(
    rows.map((r) => ({
      id: r.id,
      scoreH: r.testScoreH,
      absent: r.testAbsent,
      dateOfBirth: r.dateOfBirth,
      submittedAt: r.submittedAt.toISOString(),
    })),
    {
      tieBreak,
      passMarksH: hscClass.passMarks === null ? null : hscClass.passMarks * 100,
      selectCount: hscClass.selectCount!,
      waitlistCount: hscClass.waitlistCount ?? 0,
    },
  );
  const inputsHash = createHash('sha256')
    .update(
      JSON.stringify({
        tieBreak,
        passMarks: hscClass.passMarks,
        selectCount: hscClass.selectCount,
        waitlistCount: hscClass.waitlistCount,
        rows: rows
          .map((r) => [
            r.id,
            r.testScoreH,
            r.testAbsent,
            r.dateOfBirth,
            r.submittedAt.toISOString(),
          ])
          .sort((p, q) => (String(p[0]) < String(q[0]) ? -1 : 1)),
      }),
    )
    .digest('hex');
  const builtAt = at('10-19 11:00');
  const publishedAt = at('10-19 11:05');

  // Published (AdmissionMeritService.publish): statuses, version 1 and the published snapshot.
  for (const r of rows) {
    const o = outcomes.get(r.id)!;
    const status = publishedStatus(o.result);
    const reason = status === 'REJECTED' ? o.result : null;
    const changed = status !== r.status || reason !== r.statusReason;
    await tx.admissionApplication.update({
      where: { id: r.id },
      data: {
        testResult: o.result,
        meritPosition: o.meritPosition,
        waitlistPosition: o.waitlistPosition,
        status,
        ...(changed ? { statusReason: reason, statusBy: owner, statusAt: publishedAt } : {}),
        resultVersion: 1,
        resultMeritPosition: o.meritPosition,
        resultWaitlistPosition: o.waitlistPosition,
        resultScoreH: r.testScoreH,
        resultAbsent: r.testAbsent,
        resultFlag: null,
      } satisfies Prisma.AdmissionApplicationUncheckedUpdateInput,
      select: { id: true },
    });
  }
  await tx.admissionCycleClass.update({
    where: { id: hscClass.id },
    data: {
      meritBuiltAt: builtAt,
      meritInputsHash: inputsHash,
      resultsVersion: 1,
      resultsPublishedAt: publishedAt,
      resultsFullMarks: hscClass.fullMarks,
      resultsBuiltAt: builtAt,
    },
    select: { id: true },
  });
  return { applications: all.length };
}
