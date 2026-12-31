import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nameHasHiddenText } from '@jantrik/shared';
import type { PrismaClient } from '../src/index.js';
import { ownerClient } from './helpers.js';

// Review round 2 of self-serve step 6a (A2 names): the database refuses exactly the characters
// the API's names refuse (displayNameSchema, nameHasHiddenText), the astral format characters
// included, and a run of more than 4 combining marks. Its class is generated from Unicode's
// tables as Node has them (the migration says how); every code point is checked here, alone and
// five times over. A Node with a newer Unicode may assign new marks or format characters: then
// this test fails until a migration brings the class up to date.

const LAST = 0x10ffff;
const isSurrogate = (c: number) => c >= 0xd800 && c <= 0xdfff;

describe('sign-up names: the database refuses what the API refuses (review round 2, A2)', () => {
  let owner: PrismaClient;
  beforeAll(() => {
    owner = ownerClient();
  });
  afterAll(() => owner.$disconnect());

  it('signup_name_hidden refuses every code point and run of marks nameHasHiddenText refuses, and no other', async () => {
    const [fn] = await owner.$queryRaw<{ src: string }[]>`
      SELECT prosrc AS src FROM pg_proc WHERE oid = 'signup_name_hidden(text)'::regprocedure`;
    const pattern = /^\s*SELECT p_name ~ '((?:[^']|'')+)'\s*$/.exec(fn!.src)?.[1];
    expect(pattern, fn!.src).toBeDefined();
    const [db] = await owner.$queryRaw<{ one: number[]; five: number[] }[]>`
      SELECT ARRAY(SELECT c FROM generate_series(1, ${LAST}::int) AS c
                   WHERE (c < 55296 OR c > 57343) AND chr(c) ~ ${pattern} ORDER BY c) AS one,
             ARRAY(SELECT c FROM generate_series(1, ${LAST}::int) AS c
                   WHERE (c < 55296 OR c > 57343) AND repeat(chr(c), 5) ~ ${pattern}
                   ORDER BY c) AS five`;
    const one: number[] = [];
    const five: number[] = [];
    for (let c = 1; c <= LAST; c++) {
      if (isSurrogate(c)) continue;
      const s = String.fromCodePoint(c);
      if (nameHasHiddenText(s)) one.push(c);
      if (nameHasHiddenText(s.repeat(5))) five.push(c);
    }
    // Compared as lists of hex code points, so a difference names its characters.
    const hex = (cs: number[]) => cs.map((c) => c.toString(16));
    expect(hex(db!.one)).toEqual(hex(one));
    expect(hex(db!.five)).toEqual(hex(five));
    // Four marks in a row pass both; the fifth is refused by both.
    const [runs] = await owner.$queryRaw<{ four: boolean; five: boolean }[]>`
      SELECT signup_name_hidden('a' || repeat(chr(769), 4)) AS four,
             signup_name_hidden('a' || repeat(chr(769), 5)) AS five`;
    expect(runs).toEqual({ four: false, five: true });
    expect(nameHasHiddenText(`a${'\u0301'.repeat(4)}`)).toBe(false);
    expect(nameHasHiddenText(`a${'\u0301'.repeat(5)}`)).toBe(true);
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
