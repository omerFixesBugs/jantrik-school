import { randomUUID } from 'node:crypto';
import {
  type AdmissionApplicationDetail,
  type AdmissionLeadConverted,
  type AdmissionLeadDetail,
  type AdmissionLeadSourceView,
  type AdmissionLeadsPage,
  type AssetCreated,
  type AssetTagLookup,
  type LibraryCopyLookup,
  type LibraryTitleDetail,
  type MeContext,
  type ModuleTrialRequestView,
  type PlatformInstituteDetail,
  type SetupClassLevel,
  type TransportRouteListItem,
  type TransportStopView,
  type TransportVehicleView,
} from '@jantrik/shared';
import type { Test } from 'supertest';
import {
  admissionCycle,
  admissionSchool,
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
  type Harness,
} from './support/harness.js';
import { platform, platformAdminCookie } from './support/platform.js';

type Method = 'get' | 'post' | 'put' | 'patch';
type Route = [Method, string, object?];

/**
 * Module keys (the owner's decision of 20 Dec 2026, docs/plans/phase2.md → Module keys, Tier C):
 * the admission CRM, the library, transport and the asset register leave CORE for ADMISSION_CRM,
 * LIBRARY, TRANSPORT and ASSETS. While one is off, every one of its routes answers the module
 * guard's refusal (403 "Module not enabled") to every role, the scan desks and the guardian's
 * transport card included; on, they work. The platform switches each past the modules cache;
 * switching off deletes nothing, and what lives in CORE (the applications made from leads, a class
 * level's count of its leads) keeps working.
 */
describe('module keys: ADMISSION_CRM, LIBRARY, TRANSPORT and ASSETS', () => {
  let h: Harness;
  let p: ReturnType<typeof platform>;
  /** The four on at the start; OWNER, ADMIN, TEACHER and ACCOUNTANT, and a STAFF member. */
  let s: AdmissionSchool;
  let staff: string;

  const send = (token: string, [method, path, body]: Route): Test => {
    const r = http(h)[method](path).set(bearer(token));
    return method === 'get' ? r : r.send(body ?? {});
  };
  const call = (token: string, method: Method, path: string, body?: object) =>
    send(token, [method, path, body]);
  const tokens = () => [
    s.tokens.owner,
    s.tokens.admin,
    s.tokens.teacher,
    s.tokens.accountant,
    staff,
  ];
  /** Every route listed refuses with the module guard's words (not a role's, not a 404). */
  const expectOff = async (routes: Route[]) => {
    for (const route of routes) {
      const res = await send(s.tokens.owner, route);
      expect([res.status, res.body.message], `${route[0]} ${route[1]}`).toEqual([
        403,
        'Module not enabled',
      ]);
    }
    // Every staff role, on a route each of them may use while the module is on.
    for (const token of tokens()) {
      const res = await send(token, routes[0]!);
      expect([res.status, res.body.message]).toEqual([403, 'Module not enabled']);
    }
  };
  const switchModule = async (module: string, enabled: boolean, tenantId = s.tenantId) =>
    (
      await p
        .put(`/platform/institutes/${tenantId}/modules/${module}`)
        .send({ enabled })
        .expect(200)
    ).body as PlatformInstituteDetail;
  const modulesOf = async (token: string) =>
    ((await http(h).get('/me/context').set(bearer(token)).expect(200)).body as MeContext).modules;

  beforeAll(async () => {
    h = await createHarness();
    s = await admissionSchool(h, { modules: ['ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS'] });
    const m = await addMember(h, s.tenantId, { roles: ['STAFF'], name: 'Office Staff' });
    staff = (await otpLogin(h, m.phone)).accessToken;
    p = platform(h, await platformAdminCookie(h));
  });

  afterAll(() => h.close());

  it('ADMISSION_CRM: off refuses every CRM route; the application made from a lead and the class level’s count of leads stay; on, the leads are back', async () => {
    const owner = s.tokens.owner;
    const sources = (await call(owner, 'get', '/admission/lead-sources').expect(200))
      .body as AdmissionLeadSourceView[];
    const cycle = await admissionCycle(h, s);
    const cc6 = cycle.classes.find((c) => c.classLevel.id === s.class6)!.id;
    const lead = (
      await call(owner, 'post', '/admission/leads', {
        childName: 'রাফি আহমেদ',
        phone: randomPhone(),
        classLevelId: s.class6,
        sourceId: sources[0]!.id,
      }).expect(201)
    ).body as AdmissionLeadDetail;
    const applied = (
      await call(owner, 'post', `/admission/leads/${lead.id}/convert`, {
        ...staffApplicationBody(cc6),
        phone: lead.phone.replace(/^\+880/, '0'),
      }).expect(201)
    ).body as AdmissionLeadConverted;
    const open = (
      await call(owner, 'post', '/admission/leads', {
        childName: 'তানহা ইসলাম',
        phone: randomPhone(),
        classLevelId: s.class6,
        sourceId: sources[0]!.id,
      }).expect(201)
    ).body as AdmissionLeadDetail;

    const detail = await switchModule('ADMISSION_CRM', false);
    expect(detail.modules.find((m) => m.key === 'ADMISSION_CRM')).toMatchObject({
      enabled: false,
    });
    expect(await modulesOf(owner)).not.toContain('ADMISSION_CRM');
    await expectOff([
      ['get', '/admission/leads'],
      ['get', '/admission/leads/follow-ups'],
      ['get', '/admission/leads/counselors'],
      ['get', '/admission/leads/report'],
      ['get', '/admission/leads/export.csv'],
      ['post', '/admission/leads', {}],
      ['get', `/admission/leads/${open.id}`],
      ['patch', `/admission/leads/${open.id}`, { updatedAt: open.updatedAt, note: 'x' }],
      ['post', `/admission/leads/${open.id}/contacts`, { kind: 'CALL', note: 'x' }],
      ['post', `/admission/leads/${open.id}/progress`, { updatedAt: open.updatedAt }],
      ['post', `/admission/leads/${open.id}/convert`, staffApplicationBody(cc6)],
      ['get', '/admission/lead-sources'],
      ['post', '/admission/lead-sources', { nameBn: 'মেলা' }],
      ['put', '/admission/lead-sources/order', { ids: sources.map((x) => x.id) }],
      ['patch', `/admission/lead-sources/${sources[0]!.id}`, { nameEn: 'x' }],
    ]);
    // Admission itself is CORE: the application made from the lead, and the cycles, still work.
    const app = (
      await call(owner, 'get', `/admission/applications/${applied.application.id}`).expect(200)
    ).body as AdmissionApplicationDetail;
    expect(app.id).toBe(applied.application.id);
    await call(owner, 'get', '/admission/cycles').expect(200);
    // Setup still counts a class level's leads (a class leads name is not deleted).
    const levels = (await call(s.tokens.admin, 'get', '/setup/class-levels').expect(200))
      .body as SetupClassLevel[];
    expect(levels.find((c) => c.id === s.class6)!.usage.admissionLeads).toBe(2);

    // On again: nothing was deleted.
    await switchModule('ADMISSION_CRM', true);
    expect(await modulesOf(owner)).toContain('ADMISSION_CRM');
    const page = (await call(owner, 'get', '/admission/leads').expect(200))
      .body as AdmissionLeadsPage;
    expect(page.items.map((r) => r.id).sort()).toEqual([lead.id, open.id].sort());
    await call(staff, 'get', '/admission/leads/follow-ups').expect(200);
    await call(owner, 'get', `/admission/leads/${lead.id}`).expect(200);
  });

  it('LIBRARY: off refuses every route, the scan desk’s lookup and return included; on, the catalogue is back', async () => {
    const owner = s.tokens.owner;
    const title = (
      await call(owner, 'post', '/library/titles', { title: 'চাঁদের পাহাড়', copies: 1 }).expect(
        201,
      )
    ).body as LibraryTitleDetail;
    const accessionNo = title.copyList[0]!.accessionNo;

    await switchModule('LIBRARY', false);
    expect(await modulesOf(owner)).not.toContain('LIBRARY');
    await expectOff([
      ['get', '/library/access'],
      ['get', '/library/summary'],
      ['get', '/library/most-borrowed'],
      ['get', '/library/titles'],
      ['post', '/library/titles', { title: 'বই' }],
      ['get', `/library/titles/${title.id}`],
      ['patch', `/library/titles/${title.id}`, { updatedAt: title.updatedAt, title: 'বই' }],
      ['post', `/library/titles/${title.id}/copies`, { copies: 1 }],
      ['get', `/library/copies/lookup?accessionNo=${accessionNo}`],
      ['post', `/library/copies/${title.copyList[0]!.id}/state`, { state: 'DAMAGED' }],
      ['get', '/library/labels'],
      ['get', '/library/classes'],
      ['get', '/library/members'],
      ['get', `/library/members/students/${randomUUID()}`],
      ['get', `/library/members/staff/${randomUUID()}`],
      ['post', '/library/loans', { accessionNo }],
      ['post', '/library/loans/return', { accessionNo }],
      ['post', `/library/loans/${randomUUID()}/return`, {}],
      ['post', `/library/loans/${randomUUID()}/renew`, {}],
      ['get', '/library/overdue'],
      ['get', '/library/overdue.csv'],
      ['get', '/library/settings'],
      ['put', '/library/settings', {}],
      ['get', '/library/keepers'],
      ['get', '/library/keepers/candidates'],
      ['post', '/library/keepers', { userId: randomUUID() }],
      ['post', `/library/keepers/${randomUUID()}/remove`, {}],
      ['get', '/library/categories'],
      ['post', '/library/categories', { nameBn: 'গল্প' }],
      ['put', '/library/categories/order', { ids: [] }],
      ['patch', `/library/categories/${randomUUID()}`, { nameEn: 'x' }],
    ]);

    await switchModule('LIBRARY', true);
    expect(await modulesOf(owner)).toContain('LIBRARY');
    const found = (
      await call(owner, 'get', `/library/copies/lookup?accessionNo=${accessionNo}`).expect(200)
    ).body as LibraryCopyLookup;
    expect(found.accessionNo).toBe(accessionNo);
    await call(s.tokens.teacher, 'get', '/library/titles').expect(200);
  });

  it('ASSETS: off refuses every route, a scanned tag included; on, the register is back', async () => {
    const admin = s.tokens.admin;
    const made = (await call(admin, 'post', '/assets', { name: 'প্রজেক্টর' }).expect(201))
      .body as AssetCreated;
    const asset = made.assets[0]!;

    await switchModule('ASSETS', false);
    expect(await modulesOf(admin)).not.toContain('ASSETS');
    await expectOff([
      ['get', '/assets/access'],
      ['get', '/assets'],
      ['post', '/assets', { name: 'চেয়ার' }],
      ['get', '/assets/summary'],
      ['get', '/assets/service-due'],
      ['get', '/assets/problems'],
      ['post', `/assets/problems/${randomUUID()}/close`, { note: 'x' }],
      ['get', `/assets/labels?ids=${asset.id}`],
      ['get', '/assets/export.csv'],
      ['get', '/assets/settings'],
      ['put', '/assets/settings', {}],
      ['get', '/assets/custodians'],
      ['get', `/assets/tag/${asset.tagCode}`],
      ['get', '/assets/categories'],
      ['post', '/assets/categories', { nameBn: 'আসবাব' }],
      ['put', '/assets/categories/order', { ids: [] }],
      ['patch', `/assets/categories/${randomUUID()}`, { nameEn: 'x' }],
      ['get', '/assets/locations'],
      ['post', '/assets/locations', { nameBn: 'অফিস' }],
      ['put', '/assets/locations/order', { ids: [] }],
      ['patch', `/assets/locations/${randomUUID()}`, { nameEn: 'x' }],
      ['get', `/assets/${asset.id}`],
      ['patch', `/assets/${asset.id}`, { name: 'x' }],
      ['post', `/assets/${asset.id}/log`, { kind: 'NOTE', note: 'x' }],
    ]);

    await switchModule('ASSETS', true);
    expect(await modulesOf(admin)).toContain('ASSETS');
    const scanned = (
      await call(s.tokens.teacher, 'get', `/assets/tag/${asset.tagCode}`).expect(200)
    ).body as AssetTagLookup;
    expect(scanned.id).toBe(asset.id);
  });

  it('TRANSPORT: off refuses every route, the guardian’s card included; on, the routes are back', async () => {
    const admin = s.tokens.admin;
    const v = (
      await call(admin, 'post', '/transport/vehicles', {
        registrationNo: 'ঢাকা মেট্রো-গ ১১-০০০১',
        driverName: 'করিম মিয়া',
        driverPhone: '01711000999',
        seats: 40,
      }).expect(201)
    ).body as TransportVehicleView;
    const r = (
      await call(admin, 'post', '/transport/routes', {
        name: 'Mirpur Route',
        code: 'R-1',
        vehicleId: v.id,
      }).expect(201)
    ).body as TransportRouteListItem;
    const stop = (
      await call(admin, 'post', `/transport/routes/${r.id}/stops`, { name: 'মিরপুর ১০' }).expect(
        201,
      )
    ).body as TransportStopView;
    const g = await addMember(h, s.tenantId, { roles: ['GUARDIAN'], name: 'অভিভাবক' });
    const guardian = (await otpLogin(h, g.phone)).accessToken;

    await switchModule('TRANSPORT', false);
    expect(await modulesOf(admin)).not.toContain('TRANSPORT');
    await expectOff([
      ['get', '/transport/vehicles'],
      ['post', '/transport/vehicles', { registrationNo: 'x' }],
      ['patch', `/transport/vehicles/${v.id}`, { seats: 30 }],
      ['get', '/transport/routes'],
      ['post', '/transport/routes', { name: 'x' }],
      ['get', `/transport/routes/${r.id}`],
      ['patch', `/transport/routes/${r.id}`, { name: 'x' }],
      ['get', `/transport/routes/${r.id}/roster.csv`],
      ['post', `/transport/routes/${r.id}/stops`, { name: 'x' }],
      ['put', `/transport/routes/${r.id}/stops/order`, { ids: [stop.id] }],
      ['patch', `/transport/stops/${stop.id}`, { name: 'x' }],
      ['get', '/transport/classes'],
      ['get', `/transport/candidates?sectionId=${s.sectionThisYear}`],
      ['post', '/transport/assignments', { routeId: r.id }],
      ['post', `/transport/assignments/${randomUUID()}/end`, {}],
      ['get', `/transport/students/${randomUUID()}`],
    ]);
    // A guardian's card of a child's route: the module's refusal too, not a 404.
    const child = await call(guardian, 'get', `/me/children/${randomUUID()}/transport`);
    expect([child.status, child.body.message]).toEqual([403, 'Module not enabled']);

    // On again: nothing was deleted, and the guardian's route answers again (not their child: 404).
    await switchModule('TRANSPORT', true);
    expect(await modulesOf(admin)).toContain('TRANSPORT');
    const routes = (await call(s.tokens.teacher, 'get', '/transport/routes').expect(200))
      .body as TransportRouteListItem[];
    expect(routes.map((x) => x.id)).toEqual([r.id]);
    for (const token of tokens()) await call(token, 'get', '/transport/vehicles').expect(200);
    await call(guardian, 'get', `/me/children/${randomUUID()}/transport`).expect(404);
  });

  it('a new institute has none of the four unless chosen; the platform switches each on', async () => {
    const t = await admissionSchool(h, { bare: true });
    expect((await modulesOf(t.tokens.owner)).sort()).toEqual(['CORE']);
    await call(t.tokens.owner, 'get', '/admission/leads').expect(403);
    await call(t.tokens.owner, 'get', '/library/titles').expect(403);
    await call(t.tokens.owner, 'get', '/transport/routes').expect(403);
    await call(t.tokens.owner, 'get', '/assets').expect(403);
    const on = await switchModule('TRANSPORT', true, t.tenantId);
    expect(on.modules.find((m) => m.key === 'TRANSPORT')).toMatchObject({ enabled: true });
    expect(await modulesOf(t.tokens.owner)).toContain('TRANSPORT');
    await call(t.tokens.owner, 'get', '/transport/routes').expect(200);
    const off = await switchModule('TRANSPORT', false, t.tenantId);
    expect(off.modules.find((m) => m.key === 'TRANSPORT')).toMatchObject({ enabled: false });
    expect(await modulesOf(t.tokens.owner)).not.toContain('TRANSPORT');
  });

  it('an owner asks for a trial of the CRM, the library, transport or the assets while off', async () => {
    const t = await admissionSchool(h, { modules: ['LIBRARY'] });
    const ask = (module: string) =>
      http(h).post('/plan/module-requests').set(bearer(t.tokens.owner)).send({ module });
    for (const module of ['ADMISSION_CRM', 'TRANSPORT', 'ASSETS']) {
      const made = (await ask(module).expect(201)).body as ModuleTrialRequestView;
      expect(made.module).toBe(module);
    }
    expect((await ask('LIBRARY').expect(409)).body).toMatchObject({ code: 'MODULE_ALREADY_ON' });
  });
});
