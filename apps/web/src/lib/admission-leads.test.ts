import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMISSION_LEAD_STAGE_LABELS, type AdmissionLeadDetail } from '@jantrik/shared';
import { idParam, leadEditForm, leadEdits, progressChanges } from './admission-leads';

// The admission CRM's screens (phase 2 item 3) take a lead's id from the address (`[id]`,
// `?lead=`). It goes into API paths and links only as a UUID, through idPart() (lib/documents/ids,
// DR-A): `?lead=../../students/x` must not make the signed-in browser call another API route.

describe('idParam: only a UUID from the address is an id', () => {
  it('passes a UUID through', () => {
    const id = '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b';
    expect(idParam(id)).toBe(id);
  });

  it('anything else is no id (the page says not found and calls nothing)', () => {
    for (const bad of [
      null,
      undefined,
      '',
      '..',
      '../../students/x',
      '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b/../../students',
      '0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b?x=1',
      '//evil.example',
      ['0193b2a4-7c1e-7f00-9a2b-3c4d5e6f7a8b'],
    ]) {
      expect(idParam(bad as string | null), String(bad)).toBeNull();
    }
  });
});

describe('progressChanges: the stage dialog sends only what changed (review of #163, S1)', () => {
  const overdue = { stage: 'CONTACTED' as const, lostReason: null, nextFollowUpOn: '2026-10-01' };

  it('an overdue lead moved on: the stage alone, not its passed date', () => {
    expect(
      progressChanges(overdue, { stage: 'VISITED', lostReason: '', nextOn: '2026-10-01' }),
    ).toEqual({ stage: 'VISITED' });
  });

  it('a new date alone, a cleared date, or nothing at all', () => {
    expect(
      progressChanges(overdue, { stage: 'CONTACTED', lostReason: '', nextOn: '2026-10-25' }),
    ).toEqual({ nextFollowUpOn: '2026-10-25' });
    expect(progressChanges(overdue, { stage: 'CONTACTED', lostReason: '', nextOn: '' })).toEqual({
      nextFollowUpOn: null,
    });
    expect(
      progressChanges(overdue, { stage: 'CONTACTED', lostReason: '', nextOn: '2026-10-01' }),
    ).toBeNull();
  });

  it('a loss goes with its reason; a reworded reason resends the stage', () => {
    expect(
      progressChanges(overdue, { stage: 'LOST', lostReason: 'দূরে', nextOn: '2026-10-01' }),
    ).toEqual({ stage: 'LOST', lostReason: 'দূরে' });
    const lost = { stage: 'LOST' as const, lostReason: 'দূরে', nextFollowUpOn: null };
    expect(progressChanges(lost, { stage: 'LOST', lostReason: 'দূরে', nextOn: '' })).toBeNull();
    expect(progressChanges(lost, { stage: 'LOST', lostReason: 'অনেক দূরে', nextOn: '' })).toEqual({
      stage: 'LOST',
      lostReason: 'অনেক দূরে',
    });
  });
});

describe('leadEdits: the edit sends only the fields changed (review of #163, S2)', () => {
  const lead = {
    phone: '+8801712345678',
    childName: 'রাফি',
    guardianName: null,
    classLevel: { id: 'c6', nameBn: '', nameEn: '' },
    cycle: null,
    source: { id: 's1', nameBn: '', nameEn: null },
    counselor: { id: 'u1', name: 'A', nameBn: null },
    note: 'আগের নোট',
  } as unknown as AdmissionLeadDetail;

  it('nothing changed: no request; one field: only it, so a reassignment meanwhile stays', () => {
    const form = leadEditForm(lead);
    expect(leadEdits(lead, form)).toBeNull();
    expect(leadEdits(lead, { ...form, note: 'নতুন নোট' })).toEqual({ note: 'নতুন নোট' });
  });

  it('an emptied optional field is null; a class change takes its cycle along', () => {
    const form = leadEditForm(lead);
    expect(leadEdits(lead, { ...form, note: '', counselorUserId: '' })).toEqual({
      note: null,
      counselorUserId: null,
    });
    expect(leadEdits(lead, { ...form, classLevelId: 'c7', guardianName: 'করিম' })).toEqual({
      classLevelId: 'c7',
      guardianName: 'করিম',
    });
  });
});

const SRC = path.resolve(import.meta.dirname, '..');
const FILES = [
  'app/(app)/admission/leads',
  'app/(app)/admission/follow-ups',
  'app/(app)/admission/applications/new/page.tsx',
  'components/admission/lead-kit.tsx',
];

function sources(p: string): string[] {
  const full = path.join(SRC, p);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(path.join(p, e.name))
      : /\.tsx?$/.test(e.name) && !e.name.endsWith('.test.ts')
        ? [path.join(full, e.name)]
        : [],
  );
}

/**
 * Every value in an in-app path built at run time (`/…${x}…`): an id through idPart(), or after
 * `?` a whole query string (a URLSearchParams, which encodes its values).
 */
function unsafePathValues(code: string): string[] {
  const found: string[] = [];
  for (const m of code.matchAll(/`(\/[^`]*)`/g)) {
    for (const v of m[1]!.matchAll(/(.)?\$\{([^}]*)\}/g)) {
      const expr = v[2]!.trim();
      if (/^idPart\([\w$.]+\)$/.test(expr)) continue;
      if (v[1] === '?' && /^[A-Za-z_$][\w$]*$/.test(expr)) continue;
      found.push(`\`${m[1]}\``);
    }
  }
  return found;
}

describe('the lead screens put ids into paths only through idPart()', () => {
  it('the scan finds what it looks for', () => {
    expect(unsafePathValues('client.api(`/admission/leads/${id}`)')).toHaveLength(1);
    expect(unsafePathValues('href={`/admission/applications/new?lead=${l.id}`}')).toHaveLength(1);
    expect(unsafePathValues('`/admission/leads/report?from=${from}&to=${to}`')).toHaveLength(2);
    expect(unsafePathValues('client.api(`/admission/leads/${idPart(id)}/contacts`)')).toEqual([]);
    expect(unsafePathValues('client.api(`/admission/leads?${params}`)')).toEqual([]);
  });

  it('no lead screen builds a path from an unchecked value', () => {
    const files = FILES.flatMap(sources);
    expect(files.length).toBeGreaterThan(6);
    const problems = files.flatMap((f) => {
      const code = readFileSync(f, 'utf8');
      const rel = path.relative(SRC, f).replaceAll('\\', '/');
      const out = unsafePathValues(code).map((p) => `${rel}: ${p}`);
      if (/\bidPart\(/.test(code) && !code.includes("from '@/lib/documents/ids'")) {
        out.push(`${rel}: an idPart not from lib/documents/ids`);
      }
      return out;
    });
    expect(problems).toEqual([]);
  });

  it('the pages that read an id from the address check it before anything else', () => {
    for (const file of [
      'app/(app)/admission/leads/[id]/page.tsx',
      'app/(app)/admission/applications/new/page.tsx',
    ]) {
      expect(readFileSync(path.join(SRC, file), 'utf8'), file).toMatch(/idParam\(/);
    }
  });
});

describe('the stage names', () => {
  // The API's CSV names the stage from shared's labels; the screens from these messages.
  it('match the CSV labels in both languages', () => {
    for (const locale of ['bn', 'en'] as const) {
      const file = path.resolve(
        import.meta.dirname,
        `../../messages/admissions/leads.${locale}.json`,
      );
      const messages = JSON.parse(readFileSync(file, 'utf8')) as {
        leads: { stage: Record<string, string> };
      };
      expect(messages.leads.stage).toEqual(
        Object.fromEntries(
          Object.entries(ADMISSION_LEAD_STAGE_LABELS).map(([stage, l]) => [stage, l[locale]]),
        ),
      );
    }
  });
});
