import { withTenant } from '@jantrik/db';
import {
  addDays,
  dateToDb,
  formatBdPhone,
  type ChildTransport,
  type IsoDate,
  type StudentTransport,
  type TransportAssignResult,
  type TransportCandidate,
  type TransportClassOption,
  type TransportRouteDetail,
  type TransportRouteListItem,
  type TransportStopView,
  type TransportVehicleView,
} from '@jantrik/shared';
import { admissionSchool, api, type AdmissionSchool } from './support/admission.js';
import {
  addMember,
  createHarness,
  otpLogin,
  randomPhone,
  testToday,
  type Harness,
} from './support/harness.js';

/**
 * Phase 2 item 5, transport (docs/plans/phase2.md → P2-5, docs/transport.md): who may do what,
 * vehicles and their numbers, routes and stops, assigning, moving and removing students with
 * their dates, capacity and its override, the roster (phones for OWNER/ADMIN only), its CSV, the
 * student's page, the guardian's card, the audit rows, institutes kept apart and the races.
 */
describe('transport', () => {
  let h: Harness;
  let s: AdmissionSchool;
  let other: AdmissionSchool;
  let today: IsoDate;
  /** Class 6 ক this year: rolls 1–10; `gone` is not enrolled this year. */
  let pupils: { id: string; nameBn: string }[];
  let gone: string;
  let guardianPhone: string;
  let guardian: string;

  const admin = () => api(h, s.tokens.admin);
  const teacher = () => api(h, s.tokens.teacher);
  const pupil = (i: number) => pupils[i]!.id;
  const audits = (entityId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } }),
    );
  const vehicle = async (body: Record<string, unknown>) =>
    (
      await admin()
        .post('/transport/vehicles', {
          driverName: 'করিম মিয়া',
          driverPhone: '01711000999',
          seats: 40,
          ...body,
        })
        .expect(201)
    ).body as TransportVehicleView;
  const route = async (body: Record<string, unknown>) =>
    (await admin().post('/transport/routes', body).expect(201)).body as TransportRouteListItem;
  const stop = async (routeId: string, body: Record<string, unknown>) =>
    (await admin().post(`/transport/routes/${routeId}/stops`, body).expect(201))
      .body as TransportStopView;
  const assign = (body: Record<string, unknown>) => admin().post('/transport/assignments', body);
  const detail = async (routeId: string, who = admin()) =>
    (await who.get(`/transport/routes/${routeId}`).expect(200)).body as TransportRouteDetail;
  const studentView = async (id: string) =>
    (await admin().get(`/transport/students/${id}`).expect(200)).body as StudentTransport;
  const openCount = (studentId: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.transportAssignment.count({ where: { studentId, endedAt: null } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await admissionSchool(h, { modules: ['TRANSPORT'] });
    other = await admissionSchool(h, { modules: ['TRANSPORT'] });
    today = testToday(h);
    guardianPhone = randomPhone();
    const made = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const out: { id: string; nameBn: string }[] = [];
      const names = [
        'সুমাইয়া ইসলাম',
        'রাকিব হাসান',
        'নুসরাত জাহান',
        'তানভীর আলম',
        'মারিয়া খাতুন',
        'ফাহিম রহমান',
        'জান্নাতুল ফেরদৌস',
        'সাকিব আহমেদ',
        'তাসলিমা আক্তার',
        'মেহরাব হোসেন',
      ];
      for (let i = 0; i < names.length; i++) {
        const st = await tx.student.create({
          data: {
            tenantId: s.tenantId,
            studentCode: `TR-${s.year}-00${i + 1}`,
            nameBn: names[i]!,
            nameEn: `Rider ${i}`,
          },
        });
        await tx.enrolment.create({
          data: {
            tenantId: s.tenantId,
            studentId: st.id,
            academicYearId: s.yearId,
            classLevelId: s.class6,
            sectionId: s.sectionThisYear,
            roll: i + 1,
          },
        });
        out.push({ id: st.id, nameBn: names[i]! });
      }
      const g = await tx.guardian.create({
        data: { tenantId: s.tenantId, nameBn: 'অভিভাবক', phone: guardianPhone },
      });
      await tx.studentGuardian.create({
        data: {
          tenantId: s.tenantId,
          studentId: out[0]!.id,
          guardianId: g.id,
          relation: 'FATHER',
          isPrimary: true,
        },
      });
      const left = await tx.student.create({
        data: { tenantId: s.tenantId, studentCode: `TR-${s.year}-099`, nameBn: 'পুরোনো' },
      });
      return { out, gone: left.id };
    });
    pupils = made.out;
    gone = made.gone;
    const g = await addMember(h, s.tenantId, { phone: guardianPhone, roles: ['GUARDIAN'] });
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.guardian.updateMany({ where: { phone: guardianPhone }, data: { userId: g.userId } }),
    );
    guardian = (await otpLogin(h, guardianPhone)).accessToken;
  });

  afterAll(() => h.close());

  describe('vehicles, routes and stops', () => {
    it('a vehicle: phones normalised, its number unique however it is typed; staff read, only the office writes', async () => {
      const v = await vehicle({
        registrationNo: 'ঢাকা মেট্রো-ব ১১-২২৩৩',
        kind: 'MINIBUS',
        seats: '৩০',
        driverPhone: '০১৭১১-০০০৯৯৯',
        helperName: 'রহিম',
        helperPhone: '01811000998',
      });
      expect(v).toMatchObject({
        registrationNo: 'ঢাকা মেট্রো-ব ১১-২২৩৩',
        kind: 'MINIBUS',
        seats: 30,
        driverPhone: '+8801711000999',
        helperPhone: '+8801811000998',
        riders: 0,
        routes: [],
        isActive: true,
      });
      for (const registrationNo of ['ঢাকা মেট্রো ব ১১২২৩৩', 'ঢাকা মেট্রো-ব 11-2233']) {
        const dup = await admin()
          .post('/transport/vehicles', {
            registrationNo,
            seats: 40,
            driverName: 'অন্য',
            driverPhone: '01711000998',
          })
          .expect(409);
        expect(dup.body).toMatchObject({ code: 'VEHICLE_DUPLICATE', vehicleId: v.id });
      }
      const list = (await teacher().get('/transport/vehicles').expect(200))
        .body as TransportVehicleView[];
      expect(list.map((x) => x.id)).toContain(v.id);
      await teacher()
        .post('/transport/vehicles', {
          registrationNo: 'x 1',
          seats: 4,
          driverName: 'x',
          driverPhone: '01711000997',
        })
        .expect(403);
      await teacher().patch(`/transport/vehicles/${v.id}`, { seats: 10 }).expect(403);
      await api(h, guardian).get('/transport/vehicles').expect(403);
      const audit = await audits(v.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ entity: 'transport_vehicle', action: 'CREATE' });
    });

    it('a route: its name free among active routes (case aside), only an active vehicle; stops in order', async () => {
      const v = await vehicle({ registrationNo: 'ঢাকা মেট্রো-গ ৩১-০০০১' });
      const r = await route({ name: 'Mirpur Route', code: 'R-1', vehicleId: v.id });
      expect(r).toMatchObject({ name: 'Mirpur Route', code: 'R-1', riders: 0, vehicleRiders: 0 });
      expect(r.vehicle?.id).toBe(v.id);
      const dup = await admin().post('/transport/routes', { name: 'mirpur route' }).expect(409);
      expect(dup.body.code).toBe('ROUTE_DUPLICATE');

      const off = await vehicle({ registrationNo: 'বন্ধ গাড়ি ১' });
      await admin().patch(`/transport/vehicles/${off.id}`, { isActive: false }).expect(200);
      const inactive = await admin()
        .post('/transport/routes', { name: 'অন্য রুট', vehicleId: off.id })
        .expect(422);
      expect(inactive.body.code).toBe('VEHICLE_INACTIVE');

      const a = await stop(r.id, { name: 'মিরপুর ১০', pickupTime: '০৭:১০', dropTime: '13:40' });
      const b = await stop(r.id, { name: 'কাজীপাড়া', landmark: 'মসজিদের সামনে' });
      const c = await stop(r.id, { name: 'আগারগাঁও', pickupTime: '07:30' });
      expect(a).toMatchObject({ pickupTime: '07:10', dropTime: '13:40', sortOrder: 0 });
      expect([b.sortOrder, c.sortOrder]).toEqual([1, 2]);
      await teacher().post(`/transport/routes/${r.id}/stops`, { name: 'x' }).expect(403);

      const bad = await admin()
        .put(`/transport/routes/${r.id}/stops/order`, { ids: [c.id, a.id] })
        .expect(422);
      expect(bad.body.code).toBe('STOP_ORDER');
      const ordered = (
        await admin()
          .put(`/transport/routes/${r.id}/stops/order`, { ids: [c.id, a.id, b.id] })
          .expect(200)
      ).body as TransportRouteListItem;
      expect(ordered.stops.map((x) => x.name)).toEqual(['আগারগাঁও', 'মিরপুর ১০', 'কাজীপাড়া']);

      // Turned off: last in the list; on again: at the end of the order.
      await admin().patch(`/transport/stops/${c.id}`, { isActive: false }).expect(200);
      let d = await detail(r.id, teacher());
      expect(d.stops.map((x) => [x.name, x.isActive])).toEqual([
        ['মিরপুর ১০', true],
        ['কাজীপাড়া', true],
        ['আগারগাঁও', false],
      ]);
      await admin().patch(`/transport/stops/${c.id}`, { isActive: true }).expect(200);
      d = await detail(r.id);
      expect(d.stops.map((x) => x.name)).toEqual(['মিরপুর ১০', 'কাজীপাড়া', 'আগারগাঁও']);
      const routes = (await teacher().get('/transport/routes').expect(200))
        .body as TransportRouteListItem[];
      expect(routes.find((x) => x.id === r.id)?.stops).toHaveLength(3);
    });
  });

  describe('students', () => {
    let v: TransportVehicleView;
    let r: TransportRouteListItem;
    let r2: TransportRouteListItem;
    let a: TransportStopView;
    let b: TransportStopView;
    let walk: TransportStopView;

    beforeAll(async () => {
      v = await vehicle({ registrationNo: 'ঢাকা মেট্রো-ব ৫৫-০০০৫', seats: 3 });
      r = await route({ name: 'উত্তরা রুট', vehicleId: v.id });
      a = await stop(r.id, { name: 'উত্তরা ৭', pickupTime: '06:50' });
      b = await stop(r.id, { name: 'বিমানবন্দর', pickupTime: '07:05' });
      // A second route without a vehicle: no limit.
      r2 = await route({ name: 'হেঁটে আসা রুট' });
      walk = await stop(r2.id, { name: 'গুলশান ১' });
    });

    it('assigns students enrolled this year; another institute’s or one who left is refused', async () => {
      const res = await assign({ stopId: a.id, studentIds: [pupil(0), pupil(1)] }).expect(200);
      expect(res.body as TransportAssignResult).toMatchObject({
        assigned: 2,
        moved: 0,
        unchanged: 0,
        today,
      });
      const refused = await assign({ stopId: a.id, studentIds: [pupil(2), gone] }).expect(422);
      expect(refused.body).toMatchObject({ code: 'NOT_ENROLLED', studentIds: [gone] });
      expect(await openCount(pupil(2))).toBe(0);
      // Another institute's student is nobody here.
      const theirs = await withTenant(h.prisma, other.tenantId, (tx) =>
        tx.student.create({ data: { tenantId: other.tenantId, studentCode: 'X-1', nameBn: 'x' } }),
      );
      await assign({ stopId: a.id, studentIds: [theirs.id] }).expect(422);
      await teacher()
        .post('/transport/assignments', { stopId: a.id, studentIds: [pupil(2)] })
        .expect(403);
      // Again to the same stop: left as it is.
      const again = (await assign({ stopId: a.id, studentIds: [pupil(0)] }).expect(200))
        .body as TransportAssignResult;
      expect(again).toMatchObject({ assigned: 0, moved: 0, unchanged: 1 });
    });

    it('dates: today or up to 30 days back, never ahead', async () => {
      for (const fromDate of [addDays(today, 1), addDays(today, -31)]) {
        const res = await assign({ stopId: walk.id, studentIds: [pupil(5)], fromDate }).expect(422);
        expect(res.body).toMatchObject({
          code: 'START_DATE',
          earliest: addDays(today, -30),
          latest: today,
        });
      }
      await assign({
        stopId: walk.id,
        studentIds: [pupil(5)],
        fromDate: addDays(today, -30),
      }).expect(200);
    });

    it('a move closes the old assignment the day before and opens a new one; history kept', async () => {
      // Pupil 5 rides from x since 30 days ago; moved to a from 10 days ago.
      const fromDate = addDays(today, -10);
      const early = await assign({
        stopId: a.id,
        studentIds: [pupil(5)],
        fromDate: addDays(today, -31),
      }).expect(422);
      expect(early.body.code).toBe('START_DATE');
      const res = (await assign({ stopId: a.id, studentIds: [pupil(5)], fromDate }).expect(200))
        .body as TransportAssignResult;
      expect(res).toMatchObject({ assigned: 0, moved: 1 });
      const view = await studentView(pupil(5));
      expect(view.current).toMatchObject({
        route: { id: r.id },
        stop: { id: a.id, name: 'উত্তরা ৭', pickupTime: '06:50' },
        fromDate,
        toDate: null,
      });
      expect(view.current?.vehicle?.id).toBe(v.id);
      expect(view.history).toHaveLength(1);
      expect(view.history[0]).toMatchObject({
        stop: { id: walk.id },
        fromDate: addDays(today, -30),
        toDate: addDays(fromDate, -1),
        endReason: 'MOVED',
      });
      // A move back before the new one's start is refused.
      const back = await assign({
        stopId: walk.id,
        studentIds: [pupil(5)],
        fromDate: addDays(fromDate, -1),
      }).expect(422);
      expect(back.body).toMatchObject({ code: 'START_DATE', studentIds: [pupil(5)] });
      expect(await openCount(pupil(5))).toBe(1);
      // Every staff role reads a student's stop.
      await teacher()
        .get(`/transport/students/${pupil(5)}`)
        .expect(200);
    });

    it('capacity: over the seats is 409 with the counts; the office confirms, audited', async () => {
      // On the vehicle now: pupils 0, 1, 5 (3 seats). Moving within its route adds nobody.
      const within = (await assign({ stopId: b.id, studentIds: [pupil(1)] }).expect(200))
        .body as TransportAssignResult;
      expect(within).toMatchObject({ moved: 1 });
      const full = await assign({ stopId: b.id, studentIds: [pupil(2), pupil(3)] }).expect(409);
      expect(full.body).toMatchObject({ code: 'VEHICLE_FULL', seats: 3, riders: 3, adding: 2 });
      const ok = (
        await assign({
          stopId: b.id,
          studentIds: [pupil(2), pupil(3)],
          confirmOverCapacity: true,
        }).expect(200)
      ).body as TransportAssignResult;
      expect(ok.assigned).toBe(2);
      const row = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.transportAssignment.findFirstOrThrow({
          where: { studentId: pupil(2), endedAt: null },
        }),
      );
      const audit = await audits(row.id);
      expect(audit[0]?.newValues).toMatchObject({
        stopId: b.id,
        overCapacity: { seats: 3, riders: 3, adding: 2 },
      });

      // More seats are always fine; fewer than the riders is 409 unless confirmed.
      await admin().patch(`/transport/vehicles/${v.id}`, { seats: 6 }).expect(200);
      const seats = await admin().patch(`/transport/vehicles/${v.id}`, { seats: 4 }).expect(409);
      expect(seats.body).toMatchObject({ code: 'VEHICLE_FULL', seats: 4, riders: 5 });
      await admin()
        .patch(`/transport/vehicles/${v.id}`, { seats: 4, confirmOverCapacity: true })
        .expect(200);
      // Giving the vehicle to another route with riders: they count too.
      await assign({ stopId: walk.id, studentIds: [pupil(4)] }).expect(200);
      const moveVehicle = await admin()
        .patch(`/transport/routes/${r2.id}`, { vehicleId: v.id })
        .expect(409);
      expect(moveVehicle.body).toMatchObject({ code: 'VEHICLE_FULL', riders: 5, adding: 1 });
    });

    it('a stop, a route or a vehicle with riders is not turned off', async () => {
      const stopOff = await admin()
        .patch(`/transport/stops/${a.id}`, { isActive: false })
        .expect(409);
      expect(stopOff.body).toMatchObject({ code: 'STOP_IN_USE', count: 2 });
      const routeOff = await admin()
        .patch(`/transport/routes/${r.id}`, { isActive: false })
        .expect(409);
      expect(routeOff.body).toMatchObject({ code: 'ROUTE_IN_USE', count: 5 });
      const vehicleOff = await admin()
        .patch(`/transport/vehicles/${v.id}`, { isActive: false })
        .expect(409);
      expect(vehicleOff.body).toMatchObject({ code: 'VEHICLE_IN_USE', routes: 1 });
      // Assigning to a stop that is turned off is refused.
      const empty = await stop(r.id, { name: 'খালি স্টপ' });
      await admin().patch(`/transport/stops/${empty.id}`, { isActive: false }).expect(200);
      const res = await assign({ stopId: empty.id, studentIds: [pupil(4)] }).expect(422);
      expect(res.body.code).toBe('STOP_INACTIVE');
    });

    it('the roster: stops in order with their students; phones only for the office; who left apart', async () => {
      const d = await detail(r.id);
      expect(d.phones).toBe(true);
      expect(d.riders).toBe(5);
      expect(d.vehicleRiders).toBe(5);
      const onA = d.stops.find((x) => x.id === a.id)!;
      const onB = d.stops.find((x) => x.id === b.id)!;
      expect(onA.students.map((x) => x.studentId)).toEqual([pupil(0), pupil(5)]);
      expect(onB.students.map((x) => x.studentId)).toEqual([pupil(1), pupil(2), pupil(3)]);
      expect(onA.students[0]).toMatchObject({
        nameBn: pupils[0]!.nameBn,
        roll: 1,
        section: { id: s.sectionThisYear },
        guardianPhone,
      });
      const forTeacher = await detail(r.id, teacher());
      expect(forTeacher.phones).toBe(false);
      expect(
        forTeacher.stops.flatMap((x) => x.students).every((x) => x.guardianPhone === null),
      ).toBe(true);

      // Pupil 3 leaves the institute: off the roster, listed apart until closed.
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.update({ where: { id: pupil(3) }, data: { status: 'TRANSFERRED' } }),
      );
      const after = await detail(r.id);
      expect(after.stops.find((x) => x.id === b.id)!.students.map((x) => x.studentId)).toEqual([
        pupil(1),
        pupil(2),
      ]);
      expect(after.left.map((x) => [x.studentId, x.stop.id])).toEqual([[pupil(3), b.id]]);
      const view = await studentView(pupil(3));
      const end = await admin()
        .post(`/transport/assignments/${view.current!.id}/end`, {})
        .expect(200);
      expect((end.body as StudentTransport).current).toBeNull();
      expect((end.body as StudentTransport).history[0]).toMatchObject({
        endReason: 'REMOVED',
        toDate: addDays(today, -1),
      });
      const closedAgain = await admin()
        .post(`/transport/assignments/${view.current!.id}/end`, {})
        .expect(409);
      expect(closedAgain.body.code).toBe('ASSIGNMENT_CLOSED');
      expect((await detail(r.id)).left).toEqual([]);
    });

    it('removing: from a date not before the start; the audit rows say what happened', async () => {
      const view = await studentView(pupil(2));
      const tooEarly = await admin()
        .post(`/transport/assignments/${view.current!.id}/end`, {
          fromDate: addDays(view.current!.fromDate, -1),
        })
        .expect(422);
      expect(tooEarly.body.code).toBe('START_DATE');
      await teacher().post(`/transport/assignments/${view.current!.id}/end`, {}).expect(403);
      await admin()
        .post(`/transport/assignments/${view.current!.id}/end`, {
          fromDate: view.current!.fromDate,
        })
        .expect(200);
      const audit = await audits(view.current!.id);
      expect(audit.map((x) => x.action)).toEqual(['CREATE', 'UPDATE']);
      expect(audit[1]?.newValues).toMatchObject({
        endReason: 'REMOVED',
        toDate: addDays(view.current!.fromDate, -1),
      });
    });

    it('the CSV: stop by stop, the institute’s words, phones, formula-safe', async () => {
      await admin().patch(`/transport/stops/${a.id}`, { name: '=HYPERLINK("x")' }).expect(200);
      await admin()
        .put('/setup/labels', {
          labels: [
            { key: 'section', bn: 'ব্যাচ', en: 'Batch' },
            { key: 'roll', bn: 'আইডি', en: 'ID' },
          ],
        })
        .expect(200);
      const en = await admin().get(`/transport/routes/${r.id}/roster.csv?locale=en`).expect(200);
      expect(en.headers['content-type']).toContain('text/csv');
      const lines = en.text.replace(/^\uFEFF/, '').split('\r\n');
      expect(lines[0]).toBe(
        'Stop no.,Stop,Pickup,Drop,Student,Student no.,Class,Batch,ID,Guardian phone,From',
      );
      expect(en.text.startsWith('\uFEFF')).toBe(true);
      expect(en.text).toContain(`"'=HYPERLINK(""x"")"`);
      expect(en.text).toContain(formatBdPhone(guardianPhone));
      const bnCsv = await admin().get(`/transport/routes/${r.id}/roster.csv`).expect(200);
      expect(bnCsv.text.split('\r\n')[0]).toContain(',ব্যাচ,আইডি,');
      await teacher().get(`/transport/routes/${r.id}/roster.csv`).expect(403);
    });

    it('the picker: this year’s students of a class, with where they ride now', async () => {
      const classes = (await admin().get('/transport/classes').expect(200))
        .body as TransportClassOption[];
      expect(classes.find((c) => c.id === s.class6)?.sections.map((x) => x.id)).toContain(
        s.sectionThisYear,
      );
      const list = (
        await admin().get(`/transport/candidates?sectionId=${s.sectionThisYear}`).expect(200)
      ).body as TransportCandidate[];
      expect(list.map((c) => c.studentId)).toEqual(
        pupils.filter((_, i) => i !== 3).map((p) => p.id),
      );
      expect(list[0]?.current).toMatchObject({ routeId: r.id, stopId: a.id });
      expect(list.find((c) => c.studentId === pupil(4))?.current).toMatchObject({
        routeId: r2.id,
        stopId: walk.id,
      });
      expect(list.find((c) => c.studentId === pupil(6))?.current).toBeNull();
      await admin().get('/transport/candidates').expect(400);
      await teacher().get(`/transport/candidates?sectionId=${s.sectionThisYear}`).expect(403);
    });

    it('the guardian sees their own child’s route, stop, times and driver; never another child', async () => {
      const mine = (
        await api(h, guardian)
          .get(`/me/children/${pupil(0)}/transport`)
          .expect(200)
      ).body as ChildTransport;
      expect(mine.assignment).toMatchObject({
        route: { id: r.id, name: 'উত্তরা রুট' },
        stop: { id: a.id, pickupTime: '06:50' },
        vehicle: {
          registrationNo: 'ঢাকা মেট্রো-ব ৫৫-০০০৫',
          driverName: 'করিম মিয়া',
          driverPhone: '+8801711000999',
        },
      });
      await api(h, guardian)
        .get(`/me/children/${pupil(1)}/transport`)
        .expect(404);
      await admin()
        .get(`/me/children/${pupil(0)}/transport`)
        .expect(403);
      // A child who left shows nothing.
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.update({ where: { id: pupil(0) }, data: { status: 'TRANSFERRED' } }),
      );
      const left = (
        await api(h, guardian)
          .get(`/me/children/${pupil(0)}/transport`)
          .expect(200)
      ).body as ChildTransport;
      expect(left.assignment).toBeNull();
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.student.update({ where: { id: pupil(0) }, data: { status: 'ACTIVE' } }),
      );
    });

    it('another institute sees none of this one’s vehicles, routes or students', async () => {
      const theirs = api(h, other.tokens.admin);
      await theirs.get(`/transport/routes/${r.id}`).expect(404);
      await theirs.get(`/transport/students/${pupil(0)}`).expect(404);
      await theirs.patch(`/transport/vehicles/${v.id}`, { seats: 50 }).expect(404);
      await theirs
        .post('/transport/assignments', { stopId: a.id, studentIds: [pupil(4)] })
        .expect(404);
      const list = (await theirs.get('/transport/routes').expect(200))
        .body as TransportRouteListItem[];
      expect(list).toEqual([]);
    });

    it('races: one student to two stops at once, and two offices filling the last seat', async () => {
      const both = await Promise.all([
        assign({ stopId: walk.id, studentIds: [pupil(6)] }),
        assign({ stopId: b.id, studentIds: [pupil(6)], confirmOverCapacity: true }),
      ]);
      expect(both.map((res) => res.status)).toEqual([200, 200]);
      expect(await openCount(pupil(6))).toBe(1);
      const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.transportAssignment.findMany({ where: { studentId: pupil(6) } }),
      );
      // One opened it and the other moved it: two rows, one open.
      expect(rows).toHaveLength(2);

      // A fresh vehicle of one seat: two offices assign at once, one gets 409.
      const one = await vehicle({ registrationNo: 'এক আসন ১', seats: 1 });
      const tiny = await route({ name: 'ছোট রুট', vehicleId: one.id });
      const t1 = await stop(tiny.id, { name: 'এক' });
      const [p, q] = await Promise.all([
        assign({ stopId: t1.id, studentIds: [pupil(4)] }),
        assign({ stopId: t1.id, studentIds: [pupil(7)] }),
      ]);
      expect([p.status, q.status].sort()).toEqual([200, 409]);
      const riders = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.transportAssignment.count({ where: { routeId: tiny.id, endedAt: null } }),
      );
      expect(riders).toBe(1);
    });

    it('a ride after a removal starts after the removed one ended, alone or in a batch', async () => {
      // Pupil 8 rode from 5 days ago and stops riding today: their last day was yesterday.
      await assign({
        stopId: walk.id,
        studentIds: [pupil(8)],
        fromDate: addDays(today, -5),
      }).expect(200);
      const view = await studentView(pupil(8));
      await admin().post(`/transport/assignments/${view.current!.id}/end`, {}).expect(200);
      // Back from 30 days ago would cover the days of the removed ride: refused.
      const alone = await assign({
        stopId: walk.id,
        studentIds: [pupil(8)],
        fromDate: addDays(today, -30),
      }).expect(422);
      expect(alone.body).toMatchObject({
        code: 'START_DATE',
        earliest: today,
        latest: today,
        studentIds: [pupil(8)],
      });
      // In a batch with a student who never rode: the batch is refused, naming pupil 8.
      const batch = await assign({
        stopId: walk.id,
        studentIds: [pupil(9), pupil(8)],
        fromDate: addDays(today, -1),
      }).expect(422);
      expect(batch.body).toMatchObject({
        code: 'START_DATE',
        earliest: today,
        studentIds: [pupil(8)],
      });
      expect(await openCount(pupil(9))).toBe(0);
      // From the day after the removed ride's last day: fine.
      await assign({ stopId: walk.id, studentIds: [pupil(9), pupil(8)], fromDate: today }).expect(
        200,
      );
      const rows = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.transportAssignment.findMany({
          where: { studentId: pupil(8) },
          orderBy: { fromDate: 'asc' },
        }),
      );
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i]!.fromDate.getTime()).toBeGreaterThan(rows[i - 1]!.toDate!.getTime());
      }
    });

    it('races: a batch and a single assign of the same student at once leave one open ride', async () => {
      // Pupils 8 and 9 ride from the walking route's stop since today (the test above).
      const [batch, single] = await Promise.all([
        assign({ stopId: b.id, studentIds: [pupil(8), pupil(9)], confirmOverCapacity: true }),
        assign({ stopId: a.id, studentIds: [pupil(9)], confirmOverCapacity: true }),
      ]);
      expect([batch.status, single.status]).toEqual([200, 200]);
      expect(await openCount(pupil(9))).toBe(1);
      expect(await openCount(pupil(8))).toBe(1);
      const open = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.transportAssignment.findFirstOrThrow({ where: { studentId: pupil(9), endedAt: null } }),
      );
      expect([a.id, b.id]).toContain(open.stopId);
    });
  });

  /**
   * A deactivated student's transport is the office's alone (stricter than the student's page,
   * which still shows other staff their basics): their stop and rides are 404 for staff who do not manage, and they are not on
   * those staff's route page; OWNER/ADMIN still read them and end the ride.
   */
  describe('a deactivated student', () => {
    let staff: string;
    let r: TransportRouteListItem;
    let st: TransportStopView;
    /** Both ride from `st`; `off` is deactivated, `still` is not. */
    let still: string;
    let off: string;

    const owner = () => api(h, s.tokens.owner);
    const accountant = () => api(h, s.tokens.accountant);
    const others = () => [teacher(), accountant(), api(h, staff)];
    const managers = () => [owner(), admin()];

    beforeAll(async () => {
      const m = await addMember(h, s.tenantId, { roles: ['STAFF'] });
      staff = (await otpLogin(h, m.phone)).accessToken;
      r = await route({ name: 'মোহাম্মদপুর রুট' });
      st = await stop(r.id, { name: 'আসাদ গেট' });
      [still, off] = await withTenant(h.prisma, s.tenantId, async (tx) => {
        const ids: string[] = [];
        for (const i of [1, 2]) {
          const x = await tx.student.create({
            data: {
              tenantId: s.tenantId,
              studentCode: `TR-${s.year}-D0${i}`,
              nameBn: `বন্ধ পরীক্ষা ${i}`,
            },
          });
          await tx.enrolment.create({
            data: {
              tenantId: s.tenantId,
              studentId: x.id,
              academicYearId: s.yearId,
              classLevelId: s.class6,
              sectionId: s.sectionThisYear,
              roll: 20 + i,
            },
          });
          ids.push(x.id);
        }
        // `off` is also the demo guardian's child (their card is checked below).
        const g = await tx.guardian.findFirstOrThrow({ where: { phone: guardianPhone } });
        await tx.studentGuardian.create({
          data: {
            tenantId: s.tenantId,
            studentId: ids[1]!,
            guardianId: g.id,
            relation: 'FATHER',
            isPrimary: true,
          },
        });
        return ids as [string, string];
      });
      await assign({ stopId: st.id, studentIds: [still, off] }).expect(200);
      const before = (await api(h, guardian).get(`/me/children/${off}/transport`).expect(200))
        .body as ChildTransport;
      expect(before.assignment).toMatchObject({ stop: { id: st.id } });
      await admin().post(`/students/${off}/deactivate`).expect(200);
    });

    it('their stop and rides: 404 for staff who do not manage; OWNER/ADMIN still read them', async () => {
      for (const who of others()) {
        const res = await who.get(`/transport/students/${off}`).expect(404);
        expect(res.body.message).toBe('Student not found');
      }
      for (const who of managers()) {
        const view = (await who.get(`/transport/students/${off}`).expect(200))
          .body as StudentTransport;
        expect(view.current).toMatchObject({ route: { id: r.id }, stop: { id: st.id } });
      }
      // An active student: every staff role, as before.
      for (const who of [...others(), ...managers()]) {
        const view = (await who.get(`/transport/students/${still}`).expect(200))
          .body as StudentTransport;
        expect(view.current).toMatchObject({ stop: { id: st.id } });
      }
      // The guardian's card: their deactivated child is nobody (as before this fix).
      await api(h, guardian).get(`/me/children/${off}/transport`).expect(404);
    });

    it('the route page: apart for OWNER/ADMIN only; the counts keep their seat until it ends', async () => {
      for (const who of managers()) {
        const d = await detail(r.id, who);
        expect(d.left.map((x) => [x.studentId, x.stop.id])).toEqual([[off, st.id]]);
        expect(d.stops[0]!.students.map((x) => x.studentId)).toEqual([still]);
        expect(d.riders).toBe(2);
      }
      for (const who of others()) {
        const d = await detail(r.id, who);
        expect(d.left).toEqual([]);
        expect(d.stops[0]!.students.map((x) => x.studentId)).toEqual([still]);
        expect(d.riders).toBe(2);
      }
      // The driver's list (the CSV, and the print from the stops) never names them.
      const csv = await admin().get(`/transport/routes/${r.id}/roster.csv?locale=en`).expect(200);
      expect(csv.text).toContain(`TR-${s.year}-D01`);
      expect(csv.text).not.toContain(`TR-${s.year}-D02`);
    });

    it('OWNER/ADMIN end the ride of a deactivated student', async () => {
      const view = (await owner().get(`/transport/students/${off}`).expect(200))
        .body as StudentTransport;
      const ended = (
        await owner().post(`/transport/assignments/${view.current!.id}/end`, {}).expect(200)
      ).body as StudentTransport;
      expect(ended.current).toBeNull();
      expect(ended.history[0]).toMatchObject({ id: view.current!.id, endReason: 'REMOVED' });
      const d = await detail(r.id);
      expect(d.left).toEqual([]);
      expect(d.riders).toBe(1);
      await teacher().get(`/transport/students/${off}`).expect(404);
    });
  });

  describe('a long roster', () => {
    it('the route page and its CSV hold at most 2000 students and say when the list is cut', async () => {
      const big = await admissionSchool(h, { modules: ['TRANSPORT'] });
      const office = api(h, big.tokens.admin);
      // A route without a vehicle has no seat limit: 2001 students ride from its one stop.
      const r = (await office.post('/transport/routes', { name: 'বড় রুট' }).expect(201))
        .body as TransportRouteListItem;
      const one = (await office.post(`/transport/routes/${r.id}/stops`, { name: 'এক' }).expect(201))
        .body as TransportStopView;
      await withTenant(h.prisma, big.tenantId, async (tx) => {
        const tenantId = big.tenantId;
        await tx.student.createMany({
          data: Array.from({ length: 2001 }, (_, i) => ({
            tenantId,
            studentCode: `BIG-${String(i).padStart(4, '0')}`,
            nameBn: `শিক্ষার্থী ${i}`,
          })),
        });
        const ids = (await tx.student.findMany({ select: { id: true } })).map((x) => x.id);
        await tx.enrolment.createMany({
          data: ids.map((studentId, i) => ({
            tenantId,
            studentId,
            academicYearId: big.yearId,
            classLevelId: big.class6,
            sectionId: big.sectionThisYear,
            roll: i + 1,
          })),
        });
        await tx.transportAssignment.createMany({
          data: ids.map((studentId) => ({
            tenantId,
            studentId,
            routeId: r.id,
            stopId: one.id,
            fromDate: dateToDb(today),
            startedById: big.userIds.admin,
            startedAt: new Date(),
          })),
        });
      });
      const d = (await office.get(`/transport/routes/${r.id}`).expect(200))
        .body as TransportRouteDetail & { truncated?: boolean };
      expect(d.riders).toBe(2001);
      expect(d.truncated).toBe(true);
      expect(d.stops.flatMap((x) => x.students).length + d.left.length).toBe(2000);
      const csv = await office.get(`/transport/routes/${r.id}/roster.csv`).expect(200);
      expect(csv.headers['x-rows-truncated']).toBe('true');
      expect(
        csv.text
          .replace(/^\uFEFF/, '')
          .trimEnd()
          .split('\r\n'),
      ).toHaveLength(2001);
    });
  });
});
