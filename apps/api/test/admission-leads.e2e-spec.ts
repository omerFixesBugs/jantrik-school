import { withTenant } from '@jantrik/db';
import {
  addDays,
  type AdmissionApplicationDetail,
  type AdmissionCycleView,
  type AdmissionLeadConverted,
  type AdmissionLeadCounselor,
  type AdmissionLeadDetail,
  type AdmissionLeadFollowUps,
  type AdmissionLeadReport,
  type AdmissionLeadSourceView,
  type AdmissionLeadsPage,
  type SetupClassLevel,
} from '@jantrik/shared';
import {
  admissionCycle,
  admissionSchool,
  api,
  staffApplication,
  staffApplicationBody,
  type AdmissionSchool,
} from './support/admission.js';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  randomPhone,
  testToday,
  type Harness,
} from './support/harness.js';

const bn = (s: string) => s.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);
/** A phone as typed on a Bangla keyboard: 01XXXXXXXXX in Bangla digits. */
const typed = (e164: string) => bn(`0${e164.slice(4)}`);

/**
 * Phase 2 item 3, the admission CRM (docs/plans/phase2.md → P2-3): sources, leads, the counselor's
 * scope, duplicates, contacts and stages, follow-ups, the report, and the conversion into an
 * application through the walk-in path with all of admission's rules.
 */
describe('admission CRM: leads', () => {
  let h: Harness;
  let s: AdmissionSchool;
  let other: AdmissionSchool;
  let cycle: AdmissionCycleView;
  let cc6: string;
  let cc7: string;
  let sources: AdmissionLeadSourceView[];
  /** Two counselors: a STAFF member and a TEACHER. */
  let c1: { userId: string; token: string };
  let c2: { userId: string; token: string };
  let today: string;

  const admin = () => api(h, s.tokens.admin);
  const member = async (school: AdmissionSchool, roles: ('STAFF' | 'TEACHER')[]) => {
    const m = await addMember(h, school.tenantId, { roles, name: `Counselor ${roles[0]}` });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const newLead = async (over: Record<string, unknown> = {}) =>
    (
      await admin()
        .post('/admission/leads', {
          childName: 'রাফি আহমেদ',
          phone: randomPhone(),
          classLevelId: s.class6,
          sourceId: sources[0]!.id,
          ...over,
        })
        .expect(201)
    ).body as AdmissionLeadDetail;
  /** The lead's `updatedAt` as OWNER/ADMIN read it now (an edit and a stage change send it). */
  const seen = async (id: string) =>
    ((await admin().get(`/admission/leads/${id}`).expect(200)).body as AdmissionLeadDetail)
      .updatedAt;
  /** Any time at all, for a request refused before its copy is compared. */
  const anyTime = new Date().toISOString();
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await admissionSchool(h, { modules: ['ADMISSION_CRM'] });
    other = await admissionSchool(h, { modules: ['ADMISSION_CRM'] });
    cycle = await admissionCycle(h, s);
    cc6 = cycle.classes.find((c) => c.classLevel.id === s.class6)!.id;
    cc7 = cycle.classes.find((c) => c.classLevel.id === s.class7)!.id;
    c1 = await member(s, ['STAFF']);
    c2 = await member(s, ['TEACHER']);
    today = testToday(h);
    sources = (await admin().get('/admission/lead-sources').expect(200))
      .body as AdmissionLeadSourceView[];
  });

  afterAll(() => h.close());

  describe('sources', () => {
    it('the first read adds the defaults once; every staff role reads them', async () => {
      expect(sources.map((x) => x.nameEn)).toEqual([
        'Walk-in',
        'Phone call',
        'Facebook',
        'Website',
        'Referral',
        'Poster or leaflet',
        'Other',
      ]);
      const again = (await api(h, c1.token).get('/admission/lead-sources').expect(200))
        .body as AdmissionLeadSourceView[];
      expect(again.map((x) => x.id)).toEqual(sources.map((x) => x.id));
      // Another institute has its own list.
      const theirs = (await api(h, other.tokens.admin).get('/admission/lead-sources').expect(200))
        .body as AdmissionLeadSourceView[];
      expect(theirs.some((x) => sources.some((y) => y.id === x.id))).toBe(false);
    });

    it('OWNER/ADMIN add, rename, reorder and turn off; never twice; a turned-off source takes no lead', async () => {
      await api(h, c1.token).post('/admission/lead-sources', { nameBn: 'মেলা' }).expect(403);
      let list = (
        await admin()
          .post('/admission/lead-sources', { nameBn: 'মেলা', nameEn: 'Fair' })
          .expect(201)
      ).body as AdmissionLeadSourceView[];
      const fair = list.find((x) => x.nameEn === 'Fair')!;
      expect(fair.sortOrder).toBe(7);
      const dup = await admin().post('/admission/lead-sources', { nameBn: 'মেলা' });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('DUPLICATE');
      list = (
        await admin()
          .put('/admission/lead-sources/order', { ids: [fair.id, ...sources.map((x) => x.id)] })
          .expect(200)
      ).body as AdmissionLeadSourceView[];
      expect(list[0]!.id).toBe(fair.id);
      await admin()
        .put('/admission/lead-sources/order', { ids: [fair.id] })
        .expect(422);
      list = (
        await admin()
          .patch(`/admission/lead-sources/${fair.id}`, { nameBn: 'বইমেলা', isActive: false })
          .expect(200)
      ).body as AdmissionLeadSourceView[];
      expect(list.find((x) => x.id === fair.id)).toMatchObject({
        nameBn: 'বইমেলা',
        isActive: false,
      });
      const off = await admin().post('/admission/leads', {
        childName: 'নীলা',
        phone: randomPhone(),
        classLevelId: s.class6,
        sourceId: fair.id,
      });
      expect(off.status).toBe(422);
      expect(off.body.code).toBe('SOURCE_OFF');
      expect((await audits(fair.id)).map((a) => a.action)).toEqual(['CREATE', 'UPDATE']);
      // Another institute's source is not found.
      await api(h, other.tokens.admin)
        .patch(`/admission/lead-sources/${fair.id}`, { isActive: true })
        .expect(404);
    });
  });

  describe('a new lead', () => {
    it('phone-first: Bangla digits normalised, the counselor assigned, audited', async () => {
      const phone = randomPhone();
      const lead = await newLead({
        phone: typed(phone),
        guardianName: 'করিম আহমেদ',
        counselorUserId: c1.userId,
        nextFollowUpOn: bn(addDays(today, 2)),
        note: 'ভাই এই স্কুলে পড়ে',
      });
      expect(lead).toMatchObject({
        phone,
        stage: 'NEW',
        nextFollowUpOn: addDays(today, 2),
        counselor: { id: c1.userId, name: 'Counselor STAFF' },
        canManage: true,
        activities: [],
      });
      expect((await audits(lead.id)).map((a) => a.action)).toEqual(['CREATE']);
    });

    it('only OWNER/ADMIN make one; a counselor must be ACTIVE staff here; ids stay in the institute', async () => {
      const body = {
        childName: 'মিম',
        phone: randomPhone(),
        classLevelId: s.class6,
        sourceId: sources[0]!.id,
      };
      await api(h, c1.token).post('/admission/leads', body).expect(403);
      await api(h, s.tokens.teacher).post('/admission/leads', body).expect(403);
      // A guardian of the institute, another institute's staff, a disabled member: not counselors.
      const guardian = await addMember(h, s.tenantId, { roles: ['GUARDIAN'] });
      const theirs = await addMember(h, other.tenantId, { roles: ['STAFF'] });
      const disabled = await addMember(h, s.tenantId, { roles: ['STAFF'] });
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.membership.updateMany({
          where: { userId: disabled.userId },
          data: { status: 'DISABLED' },
        }),
      );
      for (const counselorUserId of [guardian.userId, theirs.userId, disabled.userId]) {
        const res = await admin().post('/admission/leads', { ...body, counselorUserId });
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('COUNSELOR_NOT_STAFF');
      }
      await admin()
        .post('/admission/leads', { ...body, classLevelId: other.class6 })
        .expect(404);
      const past = await admin().post('/admission/leads', {
        ...body,
        nextFollowUpOn: addDays(today, -1),
      });
      expect(past.status).toBe(422);
      expect(past.body.code).toBe('FOLLOW_UP_PAST');
      // The picker lists active staff with a profile: both counselors, not the guardian.
      const people = (await admin().get('/admission/leads/counselors').expect(200))
        .body as AdmissionLeadCounselor[];
      const ids = people.map((p) => p.userId);
      expect(ids).toEqual(expect.arrayContaining([c1.userId, c2.userId]));
      expect(ids).not.toContain(guardian.userId);
      expect(ids).not.toContain(disabled.userId);
    });

    it('the same child on the same phone as a live lead is a duplicate, with its id', async () => {
      const phone = randomPhone();
      const first = await newLead({ phone, childName: 'Rafi  Ahmed' });
      const dup = await admin().post('/admission/leads', {
        childName: 'rafi ahmed',
        phone: typed(phone),
        classLevelId: s.class7,
        sourceId: sources[1]!.id,
      });
      expect(dup.status).toBe(409);
      expect(dup.body).toMatchObject({ code: 'LEAD_DUPLICATE', leadId: first.id });
      // A sibling on the same phone is a lead of its own.
      await newLead({ phone, childName: 'Riya Ahmed' });
      // Lost: no longer a duplicate; brought back while a new one is live, it is.
      await admin()
        .post(`/admission/leads/${first.id}/progress`, {
          stage: 'LOST',
          lostReason: 'অন্য স্কুলে',
          updatedAt: await seen(first.id),
        })
        .expect(200);
      const again = await newLead({ phone, childName: 'Rafi Ahmed' });
      const back = await admin().post(`/admission/leads/${first.id}/progress`, {
        stage: 'CONTACTED',
        updatedAt: await seen(first.id),
      });
      expect(back.status).toBe(409);
      expect(back.body).toMatchObject({ code: 'LEAD_DUPLICATE', leadId: again.id });
      // An edit that makes a duplicate is refused too.
      const third = await newLead({ phone, childName: 'Mim Ahmed' });
      const edit = await admin().patch(`/admission/leads/${third.id}`, {
        childName: 'Riya Ahmed',
        updatedAt: third.updatedAt,
      });
      expect(edit.status).toBe(409);
    });
  });

  describe('counselors', () => {
    let mine: AdmissionLeadDetail;
    let theirs: AdmissionLeadDetail;

    beforeAll(async () => {
      mine = await newLead({ counselorUserId: c1.userId, nextFollowUpOn: today });
      theirs = await newLead({ counselorUserId: c2.userId, nextFollowUpOn: today });
    });

    it('a counselor lists and opens only their own leads; another’s is 404', async () => {
      const list = (await api(h, c1.token).get('/admission/leads').expect(200))
        .body as AdmissionLeadsPage;
      expect(list.items.length).toBeGreaterThan(0);
      expect(list.items.every((l) => l.counselor?.id === c1.userId)).toBe(true);
      expect(list.items.some((l) => l.id === mine.id)).toBe(true);
      // The counselor filter is OWNER/ADMIN's: a counselor asking for another's gets their own.
      const asked = (
        await api(h, c1.token).get(`/admission/leads?counselorId=${c2.userId}`).expect(200)
      ).body as AdmissionLeadsPage;
      expect(asked.items.some((l) => l.id === theirs.id)).toBe(false);
      const own = (await api(h, c1.token).get(`/admission/leads/${mine.id}`).expect(200))
        .body as AdmissionLeadDetail;
      expect(own.canManage).toBe(false);
      await api(h, c1.token).get(`/admission/leads/${theirs.id}`).expect(404);
      await api(h, c1.token)
        .post(`/admission/leads/${theirs.id}/contacts`, { kind: 'CALL', note: 'x' })
        .expect(404);
      await api(h, c1.token)
        .post(`/admission/leads/${theirs.id}/progress`, {
          nextFollowUpOn: today,
          updatedAt: anyTime,
        })
        .expect(404);
      await api(h, other.tokens.admin).get(`/admission/leads/${mine.id}`).expect(404);
    });

    it('a counselor never reassigns, edits, converts, downloads or reads the report', async () => {
      await api(h, c1.token)
        .patch(`/admission/leads/${mine.id}`, { counselorUserId: c2.userId, updatedAt: anyTime })
        .expect(403);
      await api(h, c1.token)
        .post(`/admission/leads/${mine.id}/convert`, staffApplicationBody(cc6))
        .expect(403);
      await api(h, c1.token).get('/admission/leads/export.csv').expect(403);
      await api(h, c1.token).get('/admission/leads/report').expect(403);
      await api(h, c1.token).get('/admission/leads/counselors').expect(403);
      // Guardians have no route at all.
      const guardian = await addMember(h, s.tenantId, { roles: ['GUARDIAN'] });
      const token = (await otpLogin(h, guardian.phone)).accessToken;
      await api(h, token).get('/admission/leads').expect(403);
    });

    it('follow-ups: the counselor’s own today and overdue; OWNER/ADMIN everyone’s or one’s', async () => {
      const f1 = (await api(h, c1.token).get('/admission/leads/follow-ups').expect(200))
        .body as AdmissionLeadFollowUps;
      expect(f1.today).toBe(today);
      expect(f1.dueToday.map((l) => l.id)).toContain(mine.id);
      expect(f1.dueToday.map((l) => l.id)).not.toContain(theirs.id);
      const all = (await admin().get('/admission/leads/follow-ups').expect(200))
        .body as AdmissionLeadFollowUps;
      expect(all.dueToday.map((l) => l.id)).toEqual(expect.arrayContaining([mine.id, theirs.id]));
      const one = (
        await admin().get(`/admission/leads/follow-ups?counselorId=${c2.userId}`).expect(200)
      ).body as AdmissionLeadFollowUps;
      expect(one.dueToday.map((l) => l.id)).toEqual([theirs.id]);
      // An overdue one (the date passed since it was set).
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.admissionLead.update({
          where: { id: mine.id },
          data: { nextFollowUpOn: new Date(`${addDays(today, -3)}T00:00:00Z`) },
        }),
      );
      const late = (await api(h, c1.token).get('/admission/leads/follow-ups').expect(200))
        .body as AdmissionLeadFollowUps;
      expect(late.overdue.map((l) => l.id)).toContain(mine.id);
      const filtered = (
        await admin().get(`/admission/leads?followUp=overdue&counselorId=${c1.userId}`).expect(200)
      ).body as AdmissionLeadsPage;
      expect(filtered.items.map((l) => l.id)).toContain(mine.id);
    });

    it('OWNER/ADMIN reassign; the old counselor loses the lead, the new one has it', async () => {
      const lead = await newLead({ counselorUserId: c1.userId });
      await admin()
        .patch(`/admission/leads/${lead.id}`, {
          counselorUserId: c2.userId,
          updatedAt: lead.updatedAt,
        })
        .expect(200);
      await api(h, c1.token).get(`/admission/leads/${lead.id}`).expect(404);
      await api(h, c2.token).get(`/admission/leads/${lead.id}`).expect(200);
      const audit = await audits(lead.id);
      expect(audit.at(-1)).toMatchObject({
        action: 'UPDATE',
        oldValues: { counselorUserId: c1.userId },
        newValues: { counselorUserId: c2.userId },
      });
      await admin()
        .patch(`/admission/leads/${lead.id}`, {
          counselorUserId: null,
          updatedAt: await seen(lead.id),
        })
        .expect(200);
      const unassigned = (await admin().get('/admission/leads?counselorId=none').expect(200))
        .body as AdmissionLeadsPage;
      expect(unassigned.items.some((l) => l.id === lead.id)).toBe(true);
    });
  });

  describe('contacts and stages', () => {
    it('a call moves a new lead to CONTACTED, a visit to VISITED; the timeline keeps each, newest first', async () => {
      const lead = await newLead({ counselorUserId: c1.userId });
      const c = api(h, c1.token);
      let d = (
        await c
          .post(`/admission/leads/${lead.id}/contacts`, {
            kind: 'CALL',
            note: 'বাবার সাথে কথা হয়েছে',
            nextFollowUpOn: bn(addDays(today, 3)),
          })
          .expect(201)
      ).body as AdmissionLeadDetail;
      expect(d).toMatchObject({ stage: 'CONTACTED', nextFollowUpOn: addDays(today, 3) });
      expect(d.lastContactAt).not.toBeNull();
      d = (
        await c
          .post(`/admission/leads/${lead.id}/contacts`, { kind: 'VISIT', note: 'স্কুল দেখে গেছেন' })
          .expect(201)
      ).body as AdmissionLeadDetail;
      // A contact without a next date leaves none.
      expect(d).toMatchObject({ stage: 'VISITED', nextFollowUpOn: null });
      expect(d.activities.map((a) => [a.kind, a.stageBefore, a.stageAfter])).toEqual([
        ['VISIT', 'CONTACTED', 'VISITED'],
        ['CALL', 'NEW', 'CONTACTED'],
      ]);
      expect(d.activities[0]!.by).toMatchObject({ id: c1.userId, name: 'Counselor STAFF' });
      // A contact logged later: within 30 days, never ahead.
      const yesterday = new Date(Date.now() - 86_400_000).toISOString();
      d = (
        await c
          .post(`/admission/leads/${lead.id}/contacts`, {
            kind: 'MESSAGE',
            note: 'হোয়াটসঅ্যাপে লিখেছিলেন',
            at: yesterday,
          })
          .expect(201)
      ).body as AdmissionLeadDetail;
      expect(d.activities.at(-1)!.kind).toBe('MESSAGE');
      const ahead = await c.post(`/admission/leads/${lead.id}/contacts`, {
        kind: 'CALL',
        note: 'x',
        at: new Date(Date.now() + 3_600_000).toISOString(),
      });
      expect(ahead.status).toBe(422);
      expect(ahead.body.code).toBe('CONTACT_TIME');
    });

    it('LOST needs a reason and clears the follow-up; back from LOST is allowed and audited; APPLIED is never set by hand', async () => {
      const lead = await newLead({ counselorUserId: c1.userId, nextFollowUpOn: today });
      const c = api(h, c1.token);
      await c
        .post(`/admission/leads/${lead.id}/progress`, { stage: 'LOST', updatedAt: anyTime })
        .expect(400);
      await c
        .post(`/admission/leads/${lead.id}/progress`, { stage: 'APPLIED', updatedAt: anyTime })
        .expect(400);
      await c
        .post(`/admission/leads/${lead.id}/contacts`, { kind: 'CALL', note: 'x', stage: 'APPLIED' })
        .expect(400);
      const withDate = await c.post(`/admission/leads/${lead.id}/progress`, {
        updatedAt: lead.updatedAt,
        stage: 'LOST',
        lostReason: 'বাসা দূরে',
        nextFollowUpOn: today,
      });
      expect(withDate.status).toBe(422);
      expect(withDate.body.code).toBe('FOLLOW_UP_CLOSED');
      let d = (
        await c
          .post(`/admission/leads/${lead.id}/progress`, {
            stage: 'LOST',
            lostReason: 'বাসা দূরে',
            updatedAt: lead.updatedAt,
          })
          .expect(200)
      ).body as AdmissionLeadDetail;
      expect(d).toMatchObject({ stage: 'LOST', lostReason: 'বাসা দূরে', nextFollowUpOn: null });
      expect(d.activities[0]).toMatchObject({
        kind: 'CHANGE',
        stageBefore: 'NEW',
        stageAfter: 'LOST',
        note: 'বাসা দূরে',
      });
      // They called back: a contact brings it back, with a new follow-up.
      d = (
        await c
          .post(`/admission/leads/${lead.id}/contacts`, {
            kind: 'CALL',
            note: 'আবার আগ্রহী',
            stage: 'CONTACTED',
            nextFollowUpOn: addDays(today, 1),
          })
          .expect(201)
      ).body as AdmissionLeadDetail;
      expect(d).toMatchObject({ stage: 'CONTACTED', lostReason: null });
      const audit = await audits(lead.id);
      expect(audit.at(-1)).toMatchObject({
        oldValues: { stage: 'LOST', lostReason: 'বাসা দূরে' },
        newValues: { stage: 'CONTACTED', kind: 'CALL' },
      });
      // The follow-up alone moves, and it is never in the past.
      d = (
        await c
          .post(`/admission/leads/${lead.id}/progress`, {
            nextFollowUpOn: addDays(today, 5),
            updatedAt: d.updatedAt,
          })
          .expect(200)
      ).body as AdmissionLeadDetail;
      expect(d.nextFollowUpOn).toBe(addDays(today, 5));
      const past = await c.post(`/admission/leads/${lead.id}/progress`, {
        updatedAt: d.updatedAt,
        nextFollowUpOn: addDays(today, -1),
      });
      expect(past.body.code).toBe('FOLLOW_UP_PAST');
      // The timeline cannot be rewritten by the app.
      await expect(
        withTenant(h.prisma, s.tenantId, (tx) =>
          tx.admissionLeadActivity.deleteMany({ where: { leadId: lead.id } }),
        ),
      ).rejects.toThrow(/permission denied/i);
    });
  });

  describe('overdue leads', () => {
    it('an overdue lead changes stage with its date unchanged (sent again or left out)', async () => {
      const lead = await newLead({ counselorUserId: c1.userId });
      const c = api(h, c1.token);
      await c
        .post(`/admission/leads/${lead.id}/contacts`, {
          kind: 'CALL',
          note: 'কথা হয়েছে',
          nextFollowUpOn: today,
        })
        .expect(201);
      // The date passed since it was set.
      const past = addDays(today, -2);
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.admissionLead.update({
          where: { id: lead.id },
          data: { nextFollowUpOn: new Date(`${past}T00:00:00Z`) },
        }),
      );
      // The dialog sends the date it showed: the lead's own, unchanged, is no new past date.
      const visited = (
        await c
          .post(`/admission/leads/${lead.id}/progress`, {
            stage: 'VISITED',
            nextFollowUpOn: past,
            updatedAt: await seen(lead.id),
          })
          .expect(200)
      ).body as AdmissionLeadDetail;
      expect(visited).toMatchObject({ stage: 'VISITED', nextFollowUpOn: past });
      const back = (
        await c
          .post(`/admission/leads/${lead.id}/progress`, {
            stage: 'CONTACTED',
            updatedAt: visited.updatedAt,
          })
          .expect(200)
      ).body as AdmissionLeadDetail;
      expect(back).toMatchObject({ stage: 'CONTACTED', nextFollowUpOn: past });
      // A contact that keeps the date is fine too; a different past date is still refused.
      await c
        .post(`/admission/leads/${lead.id}/contacts`, {
          kind: 'MESSAGE',
          note: 'বার্তা পাঠানো হয়েছে',
          nextFollowUpOn: past,
        })
        .expect(201);
      const earlier = await c.post(`/admission/leads/${lead.id}/progress`, {
        updatedAt: await seen(lead.id),
        nextFollowUpOn: addDays(today, -3),
      });
      expect(earlier.status).toBe(422);
      expect(earlier.body.code).toBe('FOLLOW_UP_PAST');
    });
  });

  describe('a name whose lower case is longer', () => {
    // 'İ' lower-cases to 'i' and a combining dot: 120 of them fold to a 240-character key.
    const long = 'İ'.repeat(120);
    it('is refused with 422 NAME_TOO_LONG, made or edited', async () => {
      const made = await admin()
        .post('/admission/leads', {
          childName: long,
          phone: randomPhone(),
          classLevelId: s.class6,
          sourceId: sources[0]!.id,
        })
        .expect(422);
      expect(made.body).toMatchObject({ code: 'NAME_TOO_LONG', field: 'childName' });
      const lead = await newLead();
      const edited = await admin()
        .patch(`/admission/leads/${lead.id}`, { childName: long, updatedAt: lead.updatedAt })
        .expect(422);
      expect(edited.body).toMatchObject({ code: 'NAME_TOO_LONG', field: 'childName' });
    });
  });

  describe('a class only a lead names', () => {
    it('cannot be deleted: 409 IN_USE, its leads counted in its usage', async () => {
      const cl = (
        await admin()
          .post('/setup/class-levels', {
            code: 'HIFZ-L',
            nameBn: 'হিফজ (লিড)',
            nameEn: 'Hifz (lead)',
          })
          .expect(201)
      ).body as SetupClassLevel;
      await newLead({ classLevelId: cl.id });
      const refused = await http(h)
        .delete(`/setup/class-levels/${cl.id}`)
        .set(bearer(s.tokens.admin))
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'IN_USE', usage: { admissionLeads: 1 } });
      const listed = (await admin().get('/setup/class-levels').expect(200))
        .body as SetupClassLevel[];
      expect(listed.find((c) => c.id === cl.id)!.usage).toMatchObject({ admissionLeads: 1 });
    });
  });

  describe('a long timeline', () => {
    it('the lead shows its 200 newest activities and how many there are in all', async () => {
      const lead = await newLead({ counselorUserId: c1.userId });
      const start = Date.now() - 86_400_000;
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.admissionLeadActivity.createMany({
          data: Array.from({ length: 205 }, (_, i) => ({
            tenantId: s.tenantId,
            leadId: lead.id,
            kind: 'CALL' as const,
            at: new Date(start + i * 60_000),
            byUserId: c1.userId,
            note: `ফোন ${i}`,
            stageBefore: 'NEW' as const,
            stageAfter: 'NEW' as const,
          })),
        }),
      );
      const d = (await admin().get(`/admission/leads/${lead.id}`).expect(200))
        .body as AdmissionLeadDetail;
      expect(d.activities).toHaveLength(200);
      expect(d.activitiesTotal).toBe(205);
      expect(d.activities[0]!.note).toBe('ফোন 204');
      expect(d.activities.at(-1)!.note).toBe('ফোন 5');
    });
  });

  describe('the cycle and the class', () => {
    it('a lead’s cycle admits its class, on create and on edit; else 422', async () => {
      const only6 = await admissionCycle(h, s, { open: false });
      await admin()
        .put(`/admission/cycles/${only6.id}/classes`, {
          classes: [{ classLevelId: s.class6, seats: 40 }],
        })
        .expect(200);
      const made = await admin().post('/admission/leads', {
        childName: 'সাকিব',
        phone: randomPhone(),
        classLevelId: s.class7,
        cycleId: only6.id,
        sourceId: sources[0]!.id,
      });
      expect(made.status).toBe(422);
      expect(made.body).toMatchObject({ code: 'CYCLE_CLASS_MISMATCH', field: 'cycleId' });
      const lead = await newLead({ cycleId: only6.id });
      const moved = await admin().patch(`/admission/leads/${lead.id}`, {
        classLevelId: s.class7,
        updatedAt: lead.updatedAt,
      });
      expect(moved.status).toBe(422);
      expect(moved.body.code).toBe('CYCLE_CLASS_MISMATCH');
      // The class and the cycle changed together are fine.
      await admin()
        .patch(`/admission/leads/${lead.id}`, {
          classLevelId: s.class7,
          cycleId: null,
          updatedAt: lead.updatedAt,
        })
        .expect(200);
    });
  });

  describe('changes made meanwhile', () => {
    it('an edit or a stage change from a stale copy is 409 STALE and changes nothing', async () => {
      const lead = await newLead({ counselorUserId: c1.userId });
      const seen = lead.updatedAt;
      expect(typeof seen).toBe('string');
      // B reassigns the lead while A's edit dialog is open on the copy A loaded.
      await admin()
        .patch(`/admission/leads/${lead.id}`, { counselorUserId: c2.userId, updatedAt: seen })
        .expect(200);
      const edit = await admin().patch(`/admission/leads/${lead.id}`, {
        note: 'পুরোনো কপি থেকে',
        updatedAt: seen,
      });
      expect(edit.status).toBe(409);
      expect(edit.body.code).toBe('STALE');
      const stage = await admin().post(`/admission/leads/${lead.id}/progress`, {
        stage: 'VISITED',
        updatedAt: seen,
      });
      expect(stage.status).toBe(409);
      expect(stage.body.code).toBe('STALE');
      const now = (await admin().get(`/admission/leads/${lead.id}`).expect(200))
        .body as AdmissionLeadDetail;
      expect(now).toMatchObject({ counselor: { id: c2.userId }, note: null, stage: 'NEW' });
      // From the fresh copy both go through.
      const edited = (
        await admin()
          .patch(`/admission/leads/${lead.id}`, { note: 'নতুন কপি থেকে', updatedAt: now.updatedAt })
          .expect(200)
      ).body as AdmissionLeadDetail;
      await admin()
        .post(`/admission/leads/${lead.id}/progress`, {
          stage: 'VISITED',
          updatedAt: edited.updatedAt,
        })
        .expect(200);
    });
  });

  describe('convert to an application', () => {
    it('refused for a closed cycle, a class the lead did not ask about, or another cycle than the lead’s', async () => {
      const closed = await admissionCycle(h, s);
      await admin().post(`/admission/cycles/${closed.id}/status`, { status: 'CLOSED' }).expect(200);
      const closedCc6 = closed.classes.find((c) => c.classLevel.id === s.class6)!.id;
      const lead = await newLead();
      const shut = await admin().post(
        `/admission/leads/${lead.id}/convert`,
        staffApplicationBody(closedCc6),
      );
      expect(shut.status).toBe(409);
      expect(shut.body.code).toBe('CYCLE_NOT_OPEN');
      const wrong = await admin().post(
        `/admission/leads/${lead.id}/convert`,
        staffApplicationBody(cc7),
      );
      expect(wrong.status).toBe(422);
      expect(wrong.body.code).toBe('LEAD_CLASS_MISMATCH');
      const tied = await newLead({ cycleId: closed.id });
      const elsewhere = await admin().post(
        `/admission/leads/${tied.id}/convert`,
        staffApplicationBody(cc6),
      );
      expect(elsewhere.status).toBe(422);
      expect(elsewhere.body.code).toBe('LEAD_CYCLE_MISMATCH');
      // A class the cycle closed takes no application either.
      await admin()
        .put(`/admission/cycles/${cycle.id}/classes`, {
          classes: [
            { classLevelId: s.class6, seats: 80 },
            { classLevelId: s.class7, seats: null, isOpen: false },
          ],
        })
        .expect(200);
      const lead7 = await newLead({ classLevelId: s.class7 });
      const classShut = await admin().post(
        `/admission/leads/${lead7.id}/convert`,
        staffApplicationBody(cc7),
      );
      expect(classShut.status).toBe(409);
      expect(classShut.body.code).toBe('CLASS_CLOSED');
      await admin()
        .put(`/admission/cycles/${cycle.id}/classes`, {
          classes: [
            { classLevelId: s.class6, seats: 80 },
            { classLevelId: s.class7, seats: null, isOpen: true },
          ],
        })
        .expect(200);
      // Nothing changed on the leads.
      for (const l of [lead, tied, lead7]) {
        const d = (await admin().get(`/admission/leads/${l.id}`).expect(200))
          .body as AdmissionLeadDetail;
        expect(d.stage).toBe('NEW');
      }
    });

    it('makes the application by the walk-in path; the lead is APPLIED with the link; one lead, one application', async () => {
      const phone = randomPhone();
      const lead = await newLead({ phone, counselorUserId: c1.userId, nextFollowUpOn: today });
      const res = (
        await admin()
          .post(
            `/admission/leads/${lead.id}/convert`,
            staffApplicationBody(cc6, { phone, nameBn: 'রাফি আহমেদ' }),
          )
          .expect(201)
      ).body as AdmissionLeadConverted;
      expect(res.application.applicationNo).toMatch(/^\d{4}-\d{4}$/);
      expect(res.lead).toMatchObject({
        stage: 'APPLIED',
        applicationId: res.application.id,
        nextFollowUpOn: null,
        application: { id: res.application.id, status: 'SUBMITTED' },
      });
      expect(res.lead.activities[0]).toMatchObject({
        kind: 'CONVERTED',
        stageBefore: 'NEW',
        stageAfter: 'APPLIED',
      });
      const app = (await admin().get(`/admission/applications/${res.application.id}`).expect(200))
        .body as AdmissionApplicationDetail;
      expect(app).toMatchObject({ source: 'STAFF', phone, cycle: { id: cycle.id } });
      // The application's own audit entry, as for any walk-in.
      const appAudit = await audits(res.application.id);
      expect(appAudit.map((a) => [a.entity, a.action])).toEqual([
        ['admission_application', 'CREATE'],
      ]);
      // Once applied, it is closed: no second application, no contact, no stage, no edit.
      const twice = await admin().post(
        `/admission/leads/${lead.id}/convert`,
        staffApplicationBody(cc6),
      );
      expect(twice.status).toBe(409);
      expect(twice.body).toMatchObject({ code: 'LEAD_APPLIED', applicationId: res.application.id });
      const call = await api(h, c1.token).post(`/admission/leads/${lead.id}/contacts`, {
        kind: 'CALL',
        note: 'x',
      });
      expect(call.status).toBe(409);
      expect(call.body.code).toBe('LEAD_APPLIED');
      // LEAD_APPLIED, not STALE (also 409): the copy is not compared for a closed lead.
      const stage = await admin()
        .post(`/admission/leads/${lead.id}/progress`, { stage: 'CONTACTED', updatedAt: anyTime })
        .expect(409);
      expect(stage.body.code).toBe('LEAD_APPLIED');
      const edit = await admin()
        .patch(`/admission/leads/${lead.id}`, { note: 'x', updatedAt: anyTime })
        .expect(409);
      expect(edit.body.code).toBe('LEAD_APPLIED');
      // It left the follow-ups.
      const f = (await api(h, c1.token).get('/admission/leads/follow-ups').expect(200))
        .body as AdmissionLeadFollowUps;
      expect([...f.overdue, ...f.dueToday].some((l) => l.id === lead.id)).toBe(false);
    });

    it('admission’s own rules still apply: a duplicate application and the phone cap leave the lead as it was', async () => {
      const phone = randomPhone();
      const earlier = await staffApplication(h, s, cc6, {
        phone,
        nameBn: 'তানিয়া',
        nameEn: null,
        dateOfBirth: '2019-03-03',
      });
      const lead = await newLead({ phone, childName: 'তানিয়া' });
      const dup = await admin().post(
        `/admission/leads/${lead.id}/convert`,
        staffApplicationBody(cc6, {
          phone,
          nameBn: 'তানিয়া',
          nameEn: null,
          dateOfBirth: '2019-03-03',
          birthRegistrationNo: null,
        }),
      );
      expect(dup.status).toBe(409);
      expect(dup.body).toMatchObject({
        code: 'ADMISSION_DUPLICATE',
        applicationNo: earlier.applicationNo,
      });
      // Two more applications on the phone make three: the lead's would be the fourth.
      await staffApplication(h, s, cc6, { phone, nameBn: 'দুই', nameEn: null });
      await staffApplication(h, s, cc6, { phone, nameBn: 'তিন', nameEn: null });
      const capLead = await newLead({ phone, childName: 'চার' });
      const cap = await admin().post(
        `/admission/leads/${capLead.id}/convert`,
        staffApplicationBody(cc6, { phone, nameBn: 'চার', nameEn: null }),
      );
      expect(cap.status).toBe(422);
      expect(cap.body.code).toBe('ADMISSION_PHONE_CAP');
      for (const l of [lead, capLead]) {
        const d = (await admin().get(`/admission/leads/${l.id}`).expect(200))
          .body as AdmissionLeadDetail;
        expect(d).toMatchObject({ stage: 'NEW', applicationId: null, activities: [] });
      }
    });

    it('two conversions at once make one application', async () => {
      const lead = await newLead();
      const body = (over: Record<string, unknown>) =>
        staffApplicationBody(cc6, { phone: lead.phone, ...over });
      const [a, b] = await Promise.all([
        admin().post(`/admission/leads/${lead.id}/convert`, body({ nameBn: 'এক' })),
        admin().post(`/admission/leads/${lead.id}/convert`, body({ nameBn: 'দুই' })),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const made = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.admissionApplication.count({ where: { phone: lead.phone } }),
      );
      expect(made).toBe(1);
    });
  });

  describe('the list, the CSV and the report', () => {
    it('search by the child’s or guardian’s name or the phone (Bangla digits too); filters by stage and source', async () => {
      const phone = randomPhone();
      const lead = await newLead({
        phone,
        childName: 'সুমাইয়া',
        guardianName: 'জসিম উদ্দিন',
        sourceId: sources[2]!.id,
      });
      const find = async (q: string) =>
        (
          (
            await admin()
              .get(`/admission/leads?q=${encodeURIComponent(q)}`)
              .expect(200)
          ).body as AdmissionLeadsPage
        ).items.map((l) => l.id);
      expect(await find('সুমাইয়া')).toContain(lead.id);
      expect(await find('জসিম')).toContain(lead.id);
      expect(await find(typed(phone))).toEqual([lead.id]);
      expect(await find(bn(phone.slice(-6)))).toContain(lead.id);
      const bySource = (
        await admin().get(`/admission/leads?sourceId=${sources[2]!.id}&stage=NEW`).expect(200)
      ).body as AdmissionLeadsPage;
      expect(bySource.items.map((l) => l.id)).toContain(lead.id);
      expect(bySource.items.every((l) => l.source.id === sources[2]!.id)).toBe(true);
    });

    it('the CSV has a BOM, ASCII digits and the filter', async () => {
      const res = await admin()
        .get(`/admission/leads/export.csv?locale=en&sourceId=${sources[2]!.id}`)
        .expect(200);
      const text = res.text;
      expect(text.charCodeAt(0)).toBe(0xfeff);
      expect(text).toContain('Created,Child,Guardian,Phone');
      expect(text).toContain('সুমাইয়া');
      expect(text).not.toMatch(/[০-৯]/);
      expect(res.headers['content-type']).toContain('text/csv');
    });

    it('the CSV names the stage in the language asked and says when its 10 000-row cap cut it', async () => {
      // A fresh institute, so the row count is exactly this test's.
      const t = await admissionSchool(h, { modules: ['ADMISSION_CRM'] });
      const a = api(h, t.tokens.admin);
      const src = (await a.get('/admission/lead-sources').expect(200))
        .body as AdmissionLeadSourceView[];
      await a
        .post('/admission/leads', {
          childName: 'তানহা',
          phone: randomPhone(),
          classLevelId: t.class6,
          sourceId: src[0]!.id,
        })
        .expect(201);
      const en = await a.get('/admission/leads/export.csv?locale=en').expect(200);
      expect(en.text.split('\r\n')[1]!.split(',')[6]).toBe('New');
      expect(en.headers['x-rows-truncated']).toBeUndefined();
      const bnCsv = await a.get('/admission/leads/export.csv?locale=bn').expect(200);
      expect(bnCsv.text.split('\r\n')[1]!.split(',')[6]).toBe('নতুন');

      // 10 000 more in one statement the database runs itself: as 10 000 rows sent by createMany
      // they took 5-6.6 s on a busy PC, past the 5 s a transaction may stay open.
      const phone = randomPhone();
      const added = await withTenant(
        h.prisma,
        t.tenantId,
        (tx) => tx.$executeRaw`
          INSERT INTO admission_leads
            (id, tenant_id, child_name, name_key, phone, class_level_id, source_id, created_by_id)
          SELECT gen_random_uuid(), ${t.tenantId}::uuid, concat('শিশু ', i), concat('শিশু', i),
                 ${phone}, ${t.class6}::uuid, ${src[0]!.id}::uuid, ${t.userIds.admin}::uuid
          FROM generate_series(0, 9999) AS i`,
      );
      expect(added).toBe(10_000);
      const cut = await a.get('/admission/leads/export.csv?locale=en').expect(200);
      expect(cut.headers['x-rows-truncated']).toBe('true');
      // The header and the 10 000 oldest rows.
      expect(cut.text.trimEnd().split('\r\n')).toHaveLength(10_001);
    });

    it('the report counts leads by source and stage in the range, with the conversion rate', async () => {
      // A fresh institute, so the counts are exactly this test's.
      const t = await admissionSchool(h, { modules: ['ADMISSION_CRM'] });
      const tc = await admissionCycle(h, t);
      const tcc6 = tc.classes.find((c) => c.classLevel.id === t.class6)!.id;
      const a = api(h, t.tokens.admin);
      const src = (await a.get('/admission/lead-sources').expect(200))
        .body as AdmissionLeadSourceView[];
      const make = async (sourceId: string) =>
        (
          await a
            .post('/admission/leads', {
              childName: `শিশু ${Math.random()}`,
              phone: randomPhone(),
              classLevelId: t.class6,
              sourceId,
            })
            .expect(201)
        ).body as AdmissionLeadDetail;
      const walk1 = await make(src[0]!.id);
      await make(src[0]!.id);
      await make(src[0]!.id);
      const fb = await make(src[2]!.id);
      await a
        .post(
          `/admission/leads/${walk1.id}/convert`,
          staffApplicationBody(tcc6, { phone: walk1.phone }),
        )
        .expect(201);
      await a
        .post(`/admission/leads/${fb.id}/progress`, {
          stage: 'LOST',
          lostReason: 'দূরে',
          updatedAt: fb.updatedAt,
        })
        .expect(200);
      const r = (await a.get('/admission/leads/report').expect(200)).body as AdmissionLeadReport;
      expect(r).toMatchObject({ from: addDays(today, -29), to: today, total: 4 });
      expect(r.byStage).toEqual({ NEW: 2, CONTACTED: 0, VISITED: 0, APPLIED: 1, LOST: 1 });
      expect(r.conversionPercent).toBe(25);
      const walk = r.rows.find((x) => x.source.id === src[0]!.id)!;
      expect(walk).toMatchObject({ total: 3, conversionPercent: 33.3 });
      expect(r.rows.find((x) => x.source.id === src[2]!.id)).toMatchObject({
        total: 1,
        byStage: { LOST: 1 },
        conversionPercent: 0,
      });
      // Every source that is on is a row, zero too.
      expect(r.rows).toHaveLength(src.length);
      expect(r.rows.find((x) => x.source.id === src[1]!.id)).toMatchObject({
        total: 0,
        conversionPercent: null,
      });
      // A range before today holds none of them; a range too long is refused.
      const before = (
        await a
          .get(`/admission/leads/report?from=${addDays(today, -60)}&to=${addDays(today, -31)}`)
          .expect(200)
      ).body as AdmissionLeadReport;
      expect(before.total).toBe(0);
      await a.get(`/admission/leads/report?from=${addDays(today, -400)}&to=${today}`).expect(400);
    });

    it('the 366-day cap holds once the defaults fill in a missing end', async () => {
      // `from` alone runs to today: 401 days is too long, as when both are given.
      const long = await admin().get(`/admission/leads/report?from=${addDays(today, -400)}`);
      expect(long.status).toBe(400);
      expect(long.body.errors).toEqual([expect.objectContaining({ path: 'from' })]);
      await admin()
        .get(`/admission/leads/report?from=${addDays(today, -365)}`)
        .expect(200);
      // A `to` alone takes the 30 days before it.
      const r = (
        await admin()
          .get(`/admission/leads/report?to=${addDays(today, -100)}`)
          .expect(200)
      ).body as AdmissionLeadReport;
      expect(r).toMatchObject({ from: addDays(today, -129), to: addDays(today, -100) });
    });
  });
});
