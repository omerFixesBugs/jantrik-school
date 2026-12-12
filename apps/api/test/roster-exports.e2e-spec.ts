import { withTenant } from '@jantrik/db';
import { BANBEIS_HEADERS, ROSTER_COLUMNS, ROSTER_HEADERS } from '@jantrik/shared';
import { readSheet } from 'read-excel-file/node';
import { feesSchool, type FeesSchool } from './support/fees.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';

// Workload item 4 (13 Dec 2026): ready Excel lists for the board's registration, the stipend and
// BANBEIS, from what Jantrik holds; OWNER and ADMIN only. The layouts are drafts (verify against
// a real sample): each file's first sheet says so.

describe('roster exports', () => {
  let h: Harness;
  let s: FeesSchool;
  let other: FeesSchool;

  const download = (token: string, kind: string, query: Record<string, string> = {}) =>
    http(h)
      .get(`/roster-exports/${kind}`)
      .query(query)
      .set(bearer(token))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
  const sheet = async (body: Buffer, name: string) =>
    (await readSheet(body, name, { parseNumber: (v: string) => v })).map((row) =>
      row.map((c) => (c === null ? null : String(c))),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await feesSchool(h);
    other = await feesSchool(h);
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      await tx.student.update({
        where: { id: s.students[0]!.id },
        data: {
          nameEn: 'Tasnim Akter',
          fatherNameEn: 'Abdul Karim',
          dateOfBirth: new Date('2014-03-09'),
          gender: 'FEMALE',
          religion: 'ISLAM',
          birthRegistrationNo: '20141234567890123',
        },
      });
      await tx.student.update({
        where: { id: s.students[1]!.id },
        data: { gender: 'MALE', religion: 'HINDUISM' },
      });
    });
  });

  afterAll(() => h.close());

  it('the board’s registration list: README first, the draft columns, one row per student', async () => {
    const res = await download(s.tokens.owner, 'board-registration', {
      classLevelId: s.class6,
    }).expect(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="board-registration.xlsx"',
    );
    expect(res.headers['cache-control']).toBe('no-store');
    const readme = await sheet(res.body as Buffer, 'README');
    expect(readme.flat().join(' ')).toMatch(/verify .*against a real sample/i);

    const rows = await sheet(res.body as Buffer, 'Students');
    expect(rows[0]).toEqual(ROSTER_COLUMNS['board-registration'].map((f) => ROSTER_HEADERS[f]));
    const col = (f: string) => ROSTER_COLUMNS['board-registration'].indexOf(f as never);
    const codes = rows.slice(1).map((r) => r[col('studentCode')]);
    // Class six: students 0–2 (student 3 is in class nine).
    expect(codes.sort()).toEqual(
      [s.students[0]!.code, s.students[1]!.code, s.students[2]!.code].sort(),
    );
    const tasnim = rows.find((r) => r[col('studentCode')] === s.students[0]!.code)!;
    expect(tasnim[col('nameEn')]).toBe('Tasnim Akter');
    expect(tasnim[col('fatherNameEn')]).toBe('Abdul Karim');
    expect(tasnim[col('dateOfBirth')]).toBe('09/03/2014');
    expect(tasnim[col('gender')]).toBe('Female');
    expect(tasnim[col('religion')]).toBe('Islam');
    // Long numbers stay text, never 2.01412E+16.
    expect(tasnim[col('birthRegistrationNo')]).toBe('20141234567890123');
    expect(tasnim[col('guardianPhone')]).toBe(s.students[0]!.phone.replace(/^\+88/, ''));
  });

  it('the stipend list carries the guardian’s mobile and the year’s attendance column', async () => {
    const res = await download(s.tokens.admin, 'stipend', {
      classLevelId: s.class6,
      sectionId: s.sectionId,
    }).expect(200);
    const rows = await sheet(res.body as Buffer, 'Students');
    expect(rows[0]).toEqual(ROSTER_COLUMNS.stipend.map((f) => ROSTER_HEADERS[f]));
    expect(rows).toHaveLength(1 + 3);
    const phone = ROSTER_COLUMNS.stipend.indexOf('guardianPhone');
    for (const r of rows.slice(1)) expect(r[phone]).toMatch(/^01\d{9}$/);
    // A year's attendance per student: one class at a time.
    const whole = await download(s.tokens.admin, 'stipend').expect(400);
    expect(whole.body.toString()).toContain('CLASS_REQUIRED');
  });

  it('BANBEIS: counts per class by gender and religion, with a total row', async () => {
    const res = await download(s.tokens.owner, 'banbeis').expect(200);
    const rows = await sheet(res.body as Buffer, 'Counts');
    expect(rows[0]).toEqual([...BANBEIS_HEADERS]);
    const total = rows[rows.length - 1]!;
    expect(total[0]).toBe('Total / মোট');
    expect(Number(total[2])).toBe(4); // all four students
    expect(Number(total[3])).toBe(1); // boys
    expect(Number(total[4])).toBe(1); // girls
    expect(Number(total[6])).toBe(2); // gender not recorded
    expect(Number(total[7])).toBe(1); // Islam
    expect(Number(total[8])).toBe(1); // Hinduism
  });

  it('OWNER and ADMIN only; an unknown list or another institute’s year is 404', async () => {
    await download(s.tokens.teacher, 'board-registration').expect(403);
    await download(s.tokens.accountant, 'board-registration').expect(403);
    await download(s.tokens.guardian, 'banbeis').expect(403);
    await download(s.tokens.owner, 'admit-list').expect(404);
    const otherYear = await withTenant(h.prisma, other.tenantId, (tx) =>
      tx.academicYear.findFirstOrThrow({ where: { isCurrent: true }, select: { id: true } }),
    );
    const res = await download(s.tokens.owner, 'stipend', { academicYearId: otherYear.id }).expect(
      404,
    );
    expect(res.body.toString()).toContain('YEAR_NOT_FOUND');
    // Another institute's class names nobody here.
    const empty = await download(s.tokens.owner, 'stipend', { classLevelId: other.class6 }).expect(
      200,
    );
    expect(await sheet(empty.body as Buffer, 'Students')).toHaveLength(1);
  });

  it('a student who left is on no list, nor in the counts', async () => {
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.student.update({
        where: { id: s.students[2]!.id },
        data: { status: 'DROPPED_OUT', leftOn: new Date('2000-01-01') },
      }),
    );
    const res = await download(s.tokens.owner, 'board-registration', {
      classLevelId: s.class6,
    }).expect(200);
    const rows = await sheet(res.body as Buffer, 'Students');
    const code = ROSTER_COLUMNS['board-registration'].indexOf('studentCode');
    expect(rows.slice(1).map((r) => r[code])).toEqual([s.students[0]!.code, s.students[1]!.code]);
    const counts = await sheet(
      (await download(s.tokens.owner, 'banbeis').expect(200)).body as Buffer,
      'Counts',
    );
    expect(Number(counts[counts.length - 1]![2])).toBe(3);
  });
});
