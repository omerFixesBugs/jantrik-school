import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nameHasHiddenText } from '@jantrik/shared';
import type { PrismaClient } from '../src/index.js';
import { ownerClient } from './helpers.js';

// Review round 2 of self-serve step 6a (A2 names): the database refuses the characters the API's
// names refuse (displayNameSchema, nameHasHiddenText), the astral format characters included, and
// a run of more than 4 combining marks. PostgreSQL's regexes have no Unicode properties, so the
// function's two classes are generated from Unicode's tables as Node has them, and the function's
// comment names that Unicode version. Every code point is checked here, alone and five times over.
//
// Review round 3 (default, owner to confirm (1 Jan 2027), SS-6a.37): `.nvmrc` and the images
// say Node 24, which may move to a newer Unicode, and `engines` allows 22. So one direction is
// checked on any Node: every code point the database refuses, the API refuses too (else a name
// the API accepts would fail at the table, a 500). The other (the API refuses nothing more) only
// on the Unicode the classes were made from: on another one that test is skipped and says so,
// and a migration should make the classes again.

const LAST = 0x10ffff;
const isSurrogate = (c: number) => c >= 0xd800 && c <= 0xdfff;
/** Compared as lists of hex code points, so a difference names its characters. */
const hex = (cs: number[]) => cs.map((c) => c.toString(16));

describe('sign-up names: the database refuses what the API refuses (review round 2, A2)', () => {
  let owner: PrismaClient;
  /** The code points each refuses, alone and five in a row. */
  let db: { one: number[]; five: number[] };
  const api = { one: [] as number[], five: [] as number[] };
  /** The Unicode version the database's classes were made from (the function's comment). */
  let classesUnicode: string | undefined;
  beforeAll(async () => {
    owner = ownerClient();
    const [fn] = await owner.$queryRaw<{ src: string; comment: string | null }[]>`
      SELECT prosrc AS src, obj_description(oid, 'pg_proc') AS comment
      FROM pg_proc WHERE oid = 'signup_name_hidden(text)'::regprocedure`;
    classesUnicode = /\bUnicode (\d+\.\d+)\b/.exec(fn!.comment ?? '')?.[1];
    const pattern = /^\s*SELECT p_name ~ '((?:[^']|'')+)'\s*$/.exec(fn!.src)?.[1];
    expect(pattern, fn!.src).toBeDefined();
    const sets = await owner.$queryRaw<{ one: number[]; five: number[] }[]>`
      SELECT ARRAY(SELECT c FROM generate_series(1, ${LAST}::int) AS c
                   WHERE (c < 55296 OR c > 57343) AND chr(c) ~ ${pattern} ORDER BY c) AS one,
             ARRAY(SELECT c FROM generate_series(1, ${LAST}::int) AS c
                   WHERE (c < 55296 OR c > 57343) AND repeat(chr(c), 5) ~ ${pattern}
                   ORDER BY c) AS five`;
    db = sets[0]!;
    for (let c = 1; c <= LAST; c++) {
      if (isSurrogate(c)) continue;
      const s = String.fromCodePoint(c);
      if (nameHasHiddenText(s)) api.one.push(c);
      if (nameHasHiddenText(s.repeat(5))) api.five.push(c);
    }
  }, 120_000);
  afterAll(() => owner.$disconnect());

  it('the classes name the Unicode they were made from', () => {
    expect(classesUnicode).toMatch(/^\d+\.\d+$/);
  });

  it('on any Node, every code point and run of marks signup_name_hidden refuses, nameHasHiddenText refuses too', async () => {
    const apiOne = new Set(api.one);
    const apiFive = new Set(api.five);
    expect(hex(db.one.filter((c) => !apiOne.has(c)))).toEqual([]);
    expect(hex(db.five.filter((c) => !apiFive.has(c)))).toEqual([]);
    // Four marks in a row pass both; the fifth is refused by both.
    const [runs] = await owner.$queryRaw<{ four: boolean; five: boolean }[]>`
      SELECT signup_name_hidden('a' || repeat(chr(769), 4)) AS four,
             signup_name_hidden('a' || repeat(chr(769), 5)) AS five`;
    expect(runs).toEqual({ four: false, five: true });
    expect(nameHasHiddenText(`a${'\u0301'.repeat(4)}`)).toBe(false);
    expect(nameHasHiddenText(`a${'\u0301'.repeat(5)}`)).toBe(true);
  });

  it('on the Unicode the classes were made from, they refuse exactly what nameHasHiddenText refuses', (ctx) => {
    const found = process.versions.unicode;
    ctx.skip(
      found !== classesUnicode,
      `Node has Unicode ${found}, signup_name_hidden's classes ${classesUnicode}: ` +
        'a migration should make the classes again from this Unicode',
    );
    expect(hex(db.one)).toEqual(hex(api.one));
    expect(hex(db.five)).toEqual(hex(api.five));
  });

  it('the table and the open function use it on each name alone (a run across two names is none)', async () => {
    const [check] = await owner.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'signup_requests'::regclass AND conname = 'signup_requests_names'`;
    for (const column of ['owner_name', 'institute_name_bn', 'institute_name_en']) {
      expect(check!.def).toContain(`NOT signup_name_hidden(${column})`);
    }
    expect(check!.def).not.toMatch(/concat\(/);
    const [open] = await owner.$queryRaw<{ src: string }[]>`
      SELECT prosrc AS src FROM pg_proc WHERE proname = 'platform_system_signup_open'`;
    for (const arg of ['p_owner_name', 'p_institute_name_bn', 'p_institute_name_en']) {
      expect(open!.src).toContain(`public.signup_name_hidden(${arg})`);
    }
    // Run by the definers' owner and the table's; no login.
    const [who] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT x FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app',
                                              'jantrik_platform']) AS x
                   WHERE has_function_privilege(x, 'signup_name_hidden(text)', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(who!.who).toEqual(['jantrik_platform']);
  });
});
