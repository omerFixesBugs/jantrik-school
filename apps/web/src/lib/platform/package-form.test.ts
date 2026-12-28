import { platformCreatePackageSchema, type PlatformPackage } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  addBand,
  newPackageForm,
  packageFormOf,
  packageFromForm,
  removeBand,
  toggleModule,
} from './package-form';

// The package form on /platform/packages (self-serve step 2c): what it sends. The tests' own
// values: no package or price is written in code.

const listed: PlatformPackage = {
  id: 'p1',
  nameBn: 'মানক',
  nameEn: 'Standard',
  modules: ['ATTENDANCE', 'FEES'],
  onSale: true,
  sortOrder: 0,
  bands: [
    { upToStudents: 200, pricePaisa: 150_000 },
    { upToStudents: null, pricePaisa: 300_050 },
  ],
  institutes: 2,
  createdAt: '2026-12-01T00:00:00.000000+00:00',
  updatedAt: '2026-12-28T10:00:00.123456+00:00',
  updatedBy: 'Admin',
};

describe('the package form', () => {
  it('starts empty: no names, no modules, one open band, off sale', () => {
    expect(newPackageForm()).toEqual({
      nameBn: '',
      nameEn: '',
      modules: [],
      bands: [{ upTo: '', price: '' }],
      onSale: false,
    });
    const invalid = new Set<string>();
    packageFromForm(newPackageForm(), invalid);
    // The names, and the open band's price: nothing is priced for the admin.
    expect([...invalid].sort()).toEqual(['bands.0.pricePaisa', 'nameBn', 'nameEn']);
  });

  it('loads a package and sends it back as it was', () => {
    const form = packageFormOf(listed);
    expect(form.bands).toEqual([
      { upTo: '200', price: '1500' },
      { upTo: '', price: '3000.50' },
    ]);
    const invalid = new Set<string>();
    const sent = packageFromForm(form, invalid);
    expect(invalid.size).toBe(0);
    expect(sent).toEqual({
      nameBn: 'মানক',
      nameEn: 'Standard',
      modules: ['ATTENDANCE', 'FEES'],
      bands: listed.bands,
      onSale: true,
    });
    expect(platformCreatePackageSchema.safeParse(sent).success).toBe(true);
  });

  it('modules stay in the list’s order', () => {
    let form = toggleModule(newPackageForm(), 'FEES', true);
    form = toggleModule(form, 'ATTENDANCE', true);
    expect(form.modules).toEqual(['ATTENDANCE', 'FEES']);
    expect(toggleModule(form, 'FEES', false).modules).toEqual(['ATTENDANCE']);
  });

  it('a band is added above the open one and removed, never the open one; at most 20', () => {
    let form = packageFormOf(listed);
    form = addBand(form);
    expect(form.bands.map((b) => b.upTo)).toEqual(['200', '', '']);
    expect(form.bands.at(-1)).toEqual({ upTo: '', price: '3000.50' });
    expect(removeBand(form, 2)).toBe(form);
    expect(removeBand(form, 0).bands.map((b) => b.upTo)).toEqual(['', '']);
    for (let i = 0; i < 30; i++) form = addBand(form);
    expect(form.bands).toHaveLength(20);
  });

  it('marks each count and price that is not right', () => {
    const form = {
      ...packageFormOf(listed),
      bands: [
        { upTo: '200', price: '10' },
        { upTo: '150', price: '20' }, // not above the one before
        { upTo: '0', price: '20' }, // no students
        { upTo: '2.5', price: '20' }, // not whole
        { upTo: '300', price: '-1' }, // a price below ৳0
        { upTo: '1000001', price: '20' }, // too many students
        { upTo: 'anything', price: '1000000.01' }, // ignored: the open band; the price too large
      ],
    };
    const invalid = new Set<string>();
    packageFromForm(form, invalid);
    expect([...invalid].sort()).toEqual([
      'bands.1.upToStudents',
      'bands.2.upToStudents',
      'bands.3.upToStudents',
      'bands.4.pricePaisa',
      'bands.5.upToStudents',
      'bands.6.pricePaisa',
    ]);
  });

  it('every band needs its price typed: left empty is not right, 0 typed is ৳0', () => {
    // A forgotten price is never a free band (every institute put on the package copies it).
    const blank = new Set<string>();
    packageFromForm(
      {
        ...packageFormOf(listed),
        bands: [
          { upTo: '200', price: ' ' },
          { upTo: '', price: '' },
        ],
      },
      blank,
    );
    expect([...blank].sort()).toEqual(['bands.0.pricePaisa', 'bands.1.pricePaisa']);
    // A new package's open band starts without a price: it must be typed.
    const fresh = new Set<string>();
    packageFromForm({ ...newPackageForm(), nameBn: 'ক', nameEn: 'A' }, fresh);
    expect([...fresh]).toEqual(['bands.0.pricePaisa']);
    const typed = new Set<string>();
    const free = packageFromForm(
      { ...packageFormOf(listed), bands: [{ upTo: '', price: '0' }] },
      typed,
    );
    expect(typed.size).toBe(0);
    expect(free.bands).toEqual([{ upToStudents: null, pricePaisa: 0 }]);
  });
});
