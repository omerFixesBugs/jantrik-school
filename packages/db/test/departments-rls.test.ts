import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantClient, withTenant, type PrismaClient } from '../src/index.js';
import { INSTITUTE_TYPES } from '../src/reference-data/templates.js';
import { appClient, createTenant, ownerClient } from './helpers.js';

// Build program item 1 (docs/plans/qawmi-structure.md): departments group class levels (a Qawmi
// madrasa's Nurani/Maktab, Nazera, Hifz and Kitab; any institute may use them), copied from the
// type's template; academic_year_settings holds how new years are proposed (GREGORIAN or HIJRI),
// at most one row, with the type's default until an admin saves.
describe('departments (build program item 1)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: string;
  let b: string;
  let deptA: string;
  let classA: string;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = (await createTenant(app)).id;
    b = (await createTenant(app)).id;
    const made = await withTenant(app, a, async (tx) => {
      const d = await tx.department.create({
        data: { tenantId: a, code: 'PRIMARY', nameBn: 'প্রাথমিক', nameEn: 'Primary' },
      });
      const c = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      await tx.classLevel.update({ where: { id: c.id }, data: { departmentId: d.id } });
      return { d: d.id, c: c.id };
    });
    deptA = made.d;
    classA = made.c;
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it("another institute cannot read, change, delete or write A's departments", async () => {
    await withTenant(app, b, async (tx) => {
      expect(await tx.department.findMany()).toEqual([]);
      expect((await tx.department.updateMany({ data: { nameEn: 'x' } })).count).toBe(0);
      expect((await tx.department.deleteMany()).count).toBe(0);
    });
    await expect(
      withTenant(app, b, (tx) =>
        tx.department.create({ data: { tenantId: a, code: 'X', nameBn: 'x', nameEn: 'x' } }),
      ),
    ).rejects.toThrow();
    // No context at all: no rows.
    expect(await app.department.findMany()).toEqual([]);
    expect(
      await withTenant(app, a, (tx) => tx.department.findUniqueOrThrow({ where: { id: deptA } })),
    ).toMatchObject({ tenantId: a, code: 'PRIMARY', isActive: true });
  });

  it("a class cannot be put in another institute's department", async () => {
    const classB = await withTenant(app, b, (tx) => tx.classLevel.findFirstOrThrow());
    // The composite key (tenant_id, department_id): A's department does not exist for B's class.
    await expect(
      withTenant(app, b, (tx) =>
        tx.classLevel.update({ where: { id: classB.id }, data: { departmentId: deptA } }),
      ),
    ).rejects.toThrow();
    // In plain SQL too: it is the key that refuses it (the key's check sees past RLS).
    await expect(
      withTenant(
        app,
        b,
        (tx) =>
          tx.$executeRaw`UPDATE class_levels SET department_id = ${deptA}::uuid WHERE id = ${classB.id}::uuid`,
      ),
    ).rejects.toThrow(/class_levels_tenant_id_department_id_fkey/);
  });

  it('a department with a class in it cannot be deleted; one without can', async () => {
    await expect(
      withTenant(app, a, (tx) => tx.department.delete({ where: { id: deptA } })),
    ).rejects.toThrow();
    const spare = await withTenant(app, a, async (tx) => {
      const d = await tx.department.create({
        data: { tenantId: a, code: 'SPARE', nameBn: 'অতিরিক্ত', nameEn: 'Spare' },
      });
      await tx.department.delete({ where: { id: d.id } });
      return tx.department.findUnique({ where: { id: d.id } });
    });
    expect(spare).toBeNull();
    // The class keeps its department.
    expect(
      await withTenant(app, a, (tx) => tx.classLevel.findUniqueOrThrow({ where: { id: classA } })),
    ).toMatchObject({ departmentId: deptA });
  });

  it('a code once per institute; an Arabic name only in Arabic letters', async () => {
    await expect(
      withTenant(app, a, (tx) =>
        tx.department.create({
          data: { tenantId: a, code: 'PRIMARY', nameBn: 'আবার', nameEn: 'Again' },
        }),
      ),
    ).rejects.toThrow();
    // Another institute may use the same code.
    await withTenant(app, b, (tx) =>
      tx.department.create({
        data: { tenantId: b, code: 'PRIMARY', nameBn: 'প্রাথমিক', nameEn: 'Primary' },
      }),
    );
    for (const nameAr of ['Primary', '١٢٣', 'قسم‏', '', 'ق'.repeat(121)]) {
      await expect(
        withTenant(app, a, (tx) =>
          tx.department.create({
            data: { tenantId: a, code: 'AR', nameBn: 'আ', nameEn: 'A', nameAr },
          }),
        ),
        JSON.stringify(nameAr),
      ).rejects.toThrow(/departments_name_ar/);
    }
    await withTenant(app, a, (tx) =>
      tx.department.create({
        data: { tenantId: a, code: 'AR', nameBn: 'আ', nameEn: 'A', nameAr: 'قسم الكتب' },
      }),
    );
  });

  it('the templates are read-only for the app, and their Arabic names checked too', async () => {
    expect((await app.templateDepartment.findMany()).length).toBeGreaterThan(0);
    await expect(app.$executeRaw`UPDATE template_departments SET name_en = 'x'`).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.$executeRaw`DELETE FROM template_departments`).rejects.toThrow(
      /permission denied/,
    );
    const type = await owner.instituteType.findUniqueOrThrow({ where: { key: 'QAWMI' } });
    await expect(
      owner.templateDepartment.create({
        data: { instituteTypeId: type.id, code: 'BAD', nameBn: 'x', nameEn: 'x', nameAr: 'x' },
      }),
    ).rejects.toThrow(/template_departments_name_ar/);
  });

  it("a template class names only a department of its own type's template", async () => {
    const qawmi = await owner.instituteType.findUniqueOrThrow({ where: { key: 'QAWMI' } });
    const school = await owner.instituteType.findUniqueOrThrow({
      where: { key: 'NCTB_SCHOOL_BN' },
    });
    const hifzDept = await owner.templateDepartment.findUniqueOrThrow({
      where: { instituteTypeId_code: { instituteTypeId: qawmi.id, code: 'HIFZ' } },
    });
    const schoolClass = await owner.templateClassLevel.findFirstOrThrow({
      where: { instituteTypeId: school.id },
    });
    await expect(
      owner.templateClassLevel.update({
        where: { id: schoolClass.id },
        data: { templateDepartmentId: hifzDept.id },
      }),
    ).rejects.toThrow();
  });
});

describe('the QAWMI template: departments and jamaats (build program item 1)', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('a new madrasa gets four departments, each class in its own, Hifz on the Hifz jamaat', async () => {
    const tenant = await createTenant(app, { instituteTypeKey: 'QAWMI' });
    const db = tenantClient(app, tenant.id);
    const departments = await db.department.findMany({
      orderBy: { sortOrder: 'asc' },
      include: { classLevels: { orderBy: { sortOrder: 'asc' }, select: { code: true } } },
    });
    expect(
      departments.map((d) => [d.code, d.nameBn, d.classLevels.map((c) => c.code), d.isActive]),
    ).toEqual([
      ['NURANI', 'নূরানী / মক্তব', ['NURANI_SHISHU', 'NURANI_1', 'NURANI_2'], true],
      ['NAZERA', 'নাযেরা', ['NAZERA'], true],
      ['HIFZ', 'হিফযুল কুরআন', ['HIFZ'], true],
      [
        'KITAB',
        'কিতাব',
        [
          'CLASS_1',
          'CLASS_2',
          'CLASS_3',
          'CLASS_4',
          'CLASS_5',
          'MIZAN',
          'NAHBEMIR',
          'HIDAYATUN_NAHU',
          'KAFIYA',
          'SHARHE_BEKAYA',
          'JALALAIN',
          'MISHKAT',
          'DAWRAH',
        ],
        true,
      ],
    ]);
    // Every department and class came from the template.
    expect(departments.every((d) => d.sourceTemplateId !== null)).toBe(true);
    expect(await db.classLevel.count({ where: { departmentId: null } })).toBe(0);
    // The Hifz department's jamaat has its own name; its sections are the halaqas.
    const hifz = await db.classLevel.findFirstOrThrow({ where: { tracksHifz: true } });
    expect(hifz).toMatchObject({ code: 'HIFZ', nameBn: 'হিফয জামাত', nameEn: 'Hifz Jamaat' });
    expect(await db.classLevel.count({ where: { tracksHifz: true } })).toBe(1);
    // The department's word.
    const label = await db.tenantLabel.findFirstOrThrow({ where: { key: 'department' } });
    expect([label.valueBn, label.valueEn]).toEqual(['বিভাগ', 'Department']);
    // বিভাগ names the departments, so the (unused) study groups have another word (QS-13).
    const group = await db.tenantLabel.findFirstOrThrow({ where: { key: 'study_group' } });
    expect([group.valueBn, group.valueEn]).toEqual(['গ্রুপ', 'Group']);
  });

  it('a school gets no departments, and স্তর as the word (বিভাগ is its group)', async () => {
    const tenant = await createTenant(app);
    const db = tenantClient(app, tenant.id);
    expect(await db.department.count()).toBe(0);
    expect(await db.classLevel.count({ where: { departmentId: { not: null } } })).toBe(0);
    const labels = Object.fromEntries(
      (await db.tenantLabel.findMany()).map((l) => [l.key, [l.valueBn, l.valueEn]]),
    );
    expect(labels['department']).toEqual(['স্তর', 'Level']);
    expect(labels['study_group']).toEqual(['বিভাগ', 'Group']);
  });

  it('every type has a department word of its own, and every template class names a known department', () => {
    for (const type of INSTITUTE_TYPES) {
      expect(type.labels['department'], type.key).toBeDefined();
      // Two setup tabs with one name could not be told apart.
      expect(type.labels['department']![0], type.key).not.toBe(type.labels['study_group']?.[0]);
      expect(type.labels['department']![1], type.key).not.toBe(type.labels['study_group']?.[1]);
      const codes = new Set((type.departments ?? []).map((d) => d.code));
      for (const c of type.classLevels) {
        if (c.department) expect(codes.has(c.department), `${type.key}/${c.code}`).toBe(true);
      }
    }
  });
});

describe('academic_year_settings (build program item 1)', () => {
  let app: PrismaClient;
  let a: string;
  let b: string;
  let c: string;

  beforeAll(async () => {
    app = appClient();
    a = (await createTenant(app)).id;
    b = (await createTenant(app)).id;
    c = (await createTenant(app)).id;
    await withTenant(app, a, (tx) =>
      tx.academicYearSettings.create({ data: { tenantId: a, calendar: 'HIJRI' } }),
    );
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("another institute cannot read, change or write A's row", async () => {
    await withTenant(app, b, async (tx) => {
      expect(await tx.academicYearSettings.findMany()).toEqual([]);
      expect(
        (await tx.academicYearSettings.updateMany({ data: { calendar: 'GREGORIAN' } })).count,
      ).toBe(0);
    });
    await expect(
      withTenant(app, b, (tx) =>
        tx.academicYearSettings.create({ data: { tenantId: c, calendar: 'HIJRI' } }),
      ),
    ).rejects.toThrow();
    expect(await app.academicYearSettings.findMany()).toEqual([]);
    expect(
      await withTenant(app, a, (tx) => tx.academicYearSettings.findFirstOrThrow()),
    ).toMatchObject({ tenantId: a, calendar: 'HIJRI' });
  });

  it('one row per institute, never deleted; only the setting and its editor change', async () => {
    await expect(
      withTenant(app, a, (tx) =>
        tx.academicYearSettings.create({ data: { tenantId: a, calendar: 'GREGORIAN' } }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(app, a, (tx) => tx.$executeRaw`DELETE FROM academic_year_settings`),
    ).rejects.toThrow(/permission denied/);
    for (const set of [`tenant_id = '${b}'`, 'id = gen_random_uuid()', 'created_at = now()']) {
      await expect(
        withTenant(app, a, (tx) =>
          tx.$executeRawUnsafe(`UPDATE academic_year_settings SET ${set}`),
        ),
      ).rejects.toThrow(/permission denied/);
    }
    const changed = await withTenant(
      app,
      a,
      (tx) =>
        tx.$executeRaw`UPDATE academic_year_settings
          SET calendar = 'GREGORIAN', updated_by_id = NULL, updated_at = now()`,
    );
    expect(changed).toBe(1);
    await expect(
      withTenant(app, b, (tx) =>
        tx.academicYearSettings.create({
          data: {
            tenantId: b,
            calendar: 'HIJRI',
            updatedById: '00000000-0000-7000-8000-000000000000',
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it('QAWMI proposes Hijri years by default, the other types Gregorian; the app cannot change that', async () => {
    const types = await app.instituteType.findMany({
      select: { key: true, academicYearCalendar: true },
    });
    const byKey = Object.fromEntries(types.map((t) => [t.key, t.academicYearCalendar]));
    expect(byKey).toMatchObject({
      QAWMI: 'HIJRI',
      ALIYA: 'GREGORIAN',
      NCTB_SCHOOL_BN: 'GREGORIAN',
      NCTB_SCHOOL_EN: 'GREGORIAN',
      COACHING: 'GREGORIAN',
    });
    await expect(
      app.$executeRaw`UPDATE institute_types SET academic_year_calendar = 'HIJRI'`,
    ).rejects.toThrow(/permission denied/);
    // Provisioning writes no row: the type's default holds until an admin saves (no backfill).
    const madrasa = await createTenant(app, { instituteTypeKey: 'QAWMI' });
    expect(await withTenant(app, madrasa.id, (tx) => tx.academicYearSettings.findMany())).toEqual(
      [],
    );
  });
});
