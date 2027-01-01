import { billingMonthly, zeroModulePrices, type SignupOptions } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  emptyStart,
  initialValues,
  localProblems,
  nameEnChanged,
  slugChanged,
  startEstimate,
  startingModulesFor,
  studentsOf,
  submitBody,
  tickModule,
  typePicked,
  type StartValues,
} from './signup-form';

// The /start form (self-serve step 6b, docs/plans/self-serve-saas.md → "Part 2 as built: the
// /start pages (6b)"), loaded with its step: the type's starting set, the link name, the checks
// before sending, the body and the estimate. The types here are made up: real keys are data,
// never code.

const options = (over: Partial<SignupOptions['prices']> = {}): SignupOptions => ({
  open: true,
  types: [
    { key: 'TYPE_A', nameBn: 'ক', nameEn: 'A', startingModules: ['ATTENDANCE', 'FEES'] },
    {
      key: 'TYPE_B',
      nameBn: 'খ',
      nameEn: 'B',
      startingModules: ['ATTENDANCE', 'HIFZ', 'BOARDING'],
    },
  ],
  prices: {
    models: 'BOTH',
    minimumPaisa: 0,
    modulePrices: zeroModulePrices(),
    packages: [],
    onSale: false,
    ...over,
  },
  termsVersion: '2027-01-01',
});

const filled = (over: Partial<StartValues> = {}): StartValues => ({
  ...emptyStart(),
  ownerName: 'Rahima Khatun',
  nameBn: 'আলোর পথ স্কুল',
  nameEn: 'Alor Poth School',
  kind: 'TYPE_A',
  slug: 'alor-poth-school',
  modules: ['ATTENDANCE', 'FEES'],
  terms: true,
  ...over,
});

describe('the type’s starting set (SS-17, SS-6b.3)', () => {
  it('each type’s own set; none for a type not offered', () => {
    expect(startingModulesFor(options(), 'TYPE_A')).toEqual(['ATTENDANCE', 'FEES']);
    expect(startingModulesFor(options(), 'TYPE_B')).toEqual(['ATTENDANCE', 'HIFZ', 'BOARDING']);
    expect(startingModulesFor(options(), 'NONE')).toEqual([]);
  });

  it('a type picked ticks its set', () => {
    const a = typePicked(emptyStart(), options(), 'TYPE_A');
    expect(a).toMatchObject({ kind: 'TYPE_A', modules: ['ATTENDANCE', 'FEES'] });
    expect(typePicked(a, options(), 'TYPE_B').modules).toEqual(['ATTENDANCE', 'HIFZ', 'BOARDING']);
  });

  it('another type: its set, plus the modules ticked by hand, less those unticked by hand (review round 1, B15)', () => {
    const b = typePicked(emptyStart(), options(), 'TYPE_B');
    const mine = tickModule(tickModule(b, 'EXAMS', true), 'HIFZ', false);
    expect(mine.modules).toEqual(['ATTENDANCE', 'EXAMS', 'BOARDING']);
    // TYPE_A's set, EXAMS ticked by hand; BOARDING came with TYPE_B only.
    const a = typePicked(mine, options(), 'TYPE_A');
    expect(a.modules).toEqual(['ATTENDANCE', 'FEES', 'EXAMS']);
    // Back to TYPE_B: HIFZ, unticked by hand, stays off.
    expect(typePicked(a, options(), 'TYPE_B').modules).toEqual(['ATTENDANCE', 'EXAMS', 'BOARDING']);
    // Ticked again by hand: on with any type; a set's module unticked by hand: off with any type.
    const again = tickModule(tickModule(a, 'HIFZ', true), 'ATTENDANCE', false);
    expect(typePicked(again, options(), 'TYPE_B').modules).toEqual(['EXAMS', 'HIFZ', 'BOARDING']);
    expect(typePicked(again, options(), 'TYPE_A').modules).toEqual(['FEES', 'EXAMS', 'HIFZ']);
  });

  it('?type= picks an offered type only', () => {
    expect(initialValues(options(), 'TYPE_B')).toMatchObject({
      kind: 'TYPE_B',
      modules: ['ATTENDANCE', 'HIFZ', 'BOARDING'],
    });
    expect(initialValues(options(), 'NOPE')).toMatchObject({ kind: '', modules: [] });
    expect(initialValues(options(), null)).toEqual(emptyStart());
  });
});

describe('the link name (SS-6b.5)', () => {
  it('follows the English name until edited by hand; cleared, it follows again', () => {
    const a = nameEnChanged(emptyStart(), 'Alor Poth School');
    expect(a.slug).toBe('alor-poth-school');
    const b = slugChanged(a, 'Alor-Poth');
    expect(b.slug).toBe('alor-poth');
    expect(nameEnChanged(b, 'Another Name').slug).toBe('alor-poth');
    const c = slugChanged(b, '');
    expect(nameEnChanged(c, 'Notun Alo').slug).toBe('notun-alo');
  });
});

describe('the form before it is sent', () => {
  it('a full form has no problem', () => {
    expect(localProblems(filled(), options())).toEqual({});
  });

  it('every required field, the link-name rules, the count and the Terms', () => {
    expect(
      localProblems(
        filled({
          ownerName: ' ',
          nameBn: 'ক',
          nameEn: '',
          kind: '',
          slug: 'admin',
          students: '0',
          terms: false,
        }),
        options(),
      ),
    ).toEqual({
      ownerName: 'required',
      nameBn: 'invalid',
      nameEn: 'required',
      kind: 'required',
      slug: 'invalid',
      students: 'invalid',
      terms: 'required',
    });
    expect(localProblems(filled({ kind: 'GONE' }), options())).toEqual({ kind: 'required' });
  });

  it('students: optional, Bangla digits taken, 1 to 100 000', () => {
    expect(studentsOf('')).toBeNull();
    expect(studentsOf(' ২৫০ ')).toBe(250);
    expect(studentsOf('100000')).toBe(100_000);
    expect(studentsOf('100001')).toBeNaN();
    expect(studentsOf('12.5')).toBeNaN();
    expect(localProblems(filled({ students: '' }), options())).toEqual({});
  });

  it('the body 6a takes: the form, the checks and the page’s language', () => {
    expect(
      submitBody(filled({ students: '২৫০', modules: ['FEES', 'ATTENDANCE'] }), {
        ticket: 'tick',
        robot: 'robot',
        website: '',
        locale: 'en',
        termsVersion: '2027-01-01',
      }),
    ).toEqual({
      ownerName: 'Rahima Khatun',
      instituteNameBn: 'আলোর পথ স্কুল',
      instituteNameEn: 'Alor Poth School',
      instituteTypeKey: 'TYPE_A',
      slug: 'alor-poth-school',
      modules: ['ATTENDANCE', 'FEES'],
      studentCount: 250,
      termsVersion: '2027-01-01',
      turnstileToken: 'robot',
      formTicket: 'tick',
      website: '',
      client: 'web',
      locale: 'en',
    });
  });
});

describe('the estimate (SS-6b.4)', () => {
  const priced = options({
    modulePrices: { ...zeroModulePrices(), CORE: 1000, FEES: 500, EXAMS: 300 },
    minimumPaisa: 50_000,
    onSale: true,
  });

  it('the month /billing would work out for the picked modules, at the list’s prices', () => {
    const values = filled({ students: '120', modules: ['FEES', 'ONLINE_PAYMENTS'] });
    const shared = billingMonthly({
      activeStudents: 120,
      modulePrices: priced.prices.modulePrices,
      minimumPaisa: 50_000,
      pkg: null,
      modules: ['FEES', 'ONLINE_PAYMENTS'],
    });
    expect(startEstimate(priced, values)).toBe(shared.totalPaisa);
    expect(startEstimate(priced, values)).toBe(120 * 1500);
    // Below the minimum: the minimum.
    expect(startEstimate(priced, filled({ students: '10', modules: [] }))).toBe(50_000);
  });

  it('the shared function’s rules, not a sum of the prices (review round 1, B14)', () => {
    const list = options({
      modulePrices: {
        ...zeroModulePrices(),
        CORE: 1000,
        FEES: 500,
        ADMISSION: 400,
        ADMISSION_CRM: 700,
      },
      onSale: true,
    });
    // The CRM needs Admission: on without it, it is not billed (SS-2b.10).
    expect(startEstimate(list, filled({ students: '100', modules: ['ADMISSION_CRM'] }))).toBe(
      100 * 1000,
    );
    expect(
      startEstimate(list, filled({ students: '100', modules: ['ADMISSION', 'ADMISSION_CRM'] })),
    ).toBe(100 * (1000 + 400 + 700));
    // A package on sale is not the form's choice: the modules at the list's prices, never its band.
    const withPackage = options({
      ...list.prices,
      packages: [
        {
          id: 'p1',
          nameBn: 'প',
          nameEn: 'P',
          modules: ['FEES'],
          bands: [{ upToStudents: null, pricePaisa: 100 }],
        },
      ],
    });
    expect(startEstimate(withPackage, filled({ students: '100', modules: ['FEES'] }))).toBe(
      100 * 1500,
    );
  });

  it('none while nothing is priced, with no count, for packages only, or at ৳0', () => {
    expect(startEstimate(options(), filled({ students: '120' }))).toBeNull();
    expect(startEstimate(priced, filled({ students: '' }))).toBeNull();
    expect(
      startEstimate(options({ ...priced.prices, models: 'PACKAGES' }), filled({ students: '120' })),
    ).toBeNull();
    const freeModules = options({
      modulePrices: { ...zeroModulePrices(), LIBRARY: 200 },
      onSale: true,
    });
    expect(startEstimate(freeModules, filled({ students: '120', modules: ['FEES'] }))).toBeNull();
    // Not on sale: none, whatever a price says.
    expect(
      startEstimate(options({ ...priced.prices, onSale: false }), filled({ students: '120' })),
    ).toBeNull();
  });
});
