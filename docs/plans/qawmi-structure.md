# Build program item 1: the Qawmi structure (departments, jamats, the Hijri academic year)

Branch `feature/qawmi-structure` (on top of the competitor matrix, PR #74). Tier B: new tables
with the full checklist, new columns, template data, UI. Decisions QS-1 to QS-n in
[decisions-pending.md](../decisions-pending.md), decided alone (6 Dec 2026), for the owner to
confirm.

## The owner's words

"Qawmi structure: Hifz, Nazera, Nurani/Maktab and Kitab as departments/jamats (real classes), the
Hifz tracker attached to the Hifz jamat; Hijri academic year (Shawwal to Shaban) as an option. A
Qawmi teacher said "Hifz" shown in place of "class" was wrong."

## What exists

- QAWMI template (`templates.ts`, docs/madrasa.md): label class_level জামাত, subject কিতাব; classes
  CLASS_1–5, HIFZ "হিফযুল কুরআন" (`tracks_hifz`), MIZAN … DAWRAH. No departments, no Nazera or
  Nurani jamats. The Hifz screens name a halaqa "class name, section name", so the class
  "হিফযুল কুরআন" put the word Hifz where the jamat belongs.
- Hijri dates are display only (`hijri.ts`, `calendar_settings`: show_hijri, hijri_adjust_days).
  Academic years are Gregorian dates; the year dialog proposes "the year after" by adding a year.

## Design

### 1. Departments (any institute type)

- **`departments`** (tenant): code (unique per institute), name_bn, name_en, optional name_ar (the
  Arabic-name CHECK of class_levels), sort_order, is_active, source_template_id. Forced RLS with
  the wrapped policy; `SELECT, INSERT, UPDATE, DELETE` for the app (deleted only while unused,
  otherwise deactivated: the study-group rule). `UNIQUE (tenant_id, id)` for composite keys.
- **`class_levels.department_id`** (optional): composite key `(tenant_id, department_id)` →
  `departments (tenant_id, id)`, RESTRICT; index `(tenant_id, department_id)`. The table's grants
  already cover the column; `jantrik_admission`'s column grants do not (unchanged).
- **`template_departments`** (global, `GRANT SELECT` to the app) and
  `template_class_levels.template_department_id` (composite with the institute type, so a template
  class names a department of its own type). `provisionTenant()` copies them like study groups.
- **Label key `department`**: QAWMI বিভাগ / Department; the other types স্তর / Level (their
  study_group label is already বিভাগ). Fallback as `subject`: no backfill.
- **Exit:** `departments` INSTITUTE, `template_departments` JANTRIK.
- **API** (module CORE): `GET /setup/departments` (OWNER, ADMIN, TEACHER, ACCOUNTANT, STAFF),
  `POST`, `PATCH /:id`, `DELETE /:id` (OWNER, ADMIN; 409 IN_USE once a class uses it), audited
  as `department`. Class create/update take `departmentId` (null clears; an unknown one 404, an
  inactive one 422 INACTIVE); the class list returns it.
- **Web:** a setup tab (the department label) in the study-groups page's style; the class dialog
  gets a department picker; the setup class list shows each department as a heading over its
  classes (one list, the existing rows). Student list: a department filter when the institute has
  departments (cheap: one more `where` on the enrolment's class).

### 2. The QAWMI template

Four departments, every name and order a default to verify with a real Qawmi madrasa:

| Department (code)       | Jamats (codes)                                                         |
| ----------------------- | ---------------------------------------------------------------------- |
| নূরানী / মক্তব (NURANI) | নূরানী শিশু, নূরানী ১ম, নূরানী ২য় (NURANI_SHISHU, NURANI_1, NURANI_2) |
| নাযেরা (NAZERA)         | নাযেরা জামাত (NAZERA)                                                  |
| হিফযুল কুরআন (HIFZ)     | হিফয জামাত (HIFZ, `tracks_hifz`; its sections are the halaqas)         |
| কিতাব (KITAB)           | প্রথম–পঞ্চম শ্রেণি (CLASS_1–5), মীযান … দাওরায়ে হাদীস as today        |

Kitabs and grading unchanged, moved with their jamats; the class code HIFZ stays, so the Hifz
tracker, the demo and the tests keep working. Existing institutes are not migrated (none in
production); new provisioning and the demo seed change.

### 3. "Hifz shown in place of class"

Audit every screen that names a class (setup, students, Hifz picker/day/report/overview,
attendance, dashboards, guardian pages) for the Hifz word where the jamat name or the class label
belongs; fix data (the jamat's own name) and wording (hard-coded শ্রেণি/শাখা in the Hifz texts →
the institute's labels). Report what was found.

### 4. The Hijri academic year (optional)

- **`academic_year_calendar`** enum GREGORIAN | HIJRI. `institute_types.academic_year_calendar`
  (template default: QAWMI HIJRI, the others GREGORIAN). The institute's own choice lives in a new
  one-row tenant table **`academic_year_settings`** (calendar, updated_by_id; `SELECT, INSERT`,
  `UPDATE (calendar, updated_by_id, updated_at)`, no DELETE), written on the first save; until
  then the type's default (no backfill). Not on `calendar_settings`: its app UPDATE grant is per
  column, so a new column there needs a grant change on an existing table (Tier C).
- **API:** `GET/PUT /setup/calendar` gain `academicYearCalendar` (optional in the PUT: omitted
  leaves it), audited as `academic_year_settings`; `GET /me/context` → `calendar` carries it.
- **Pure functions** (`packages/shared/src/hijri-year.ts`, unit-tested): the Gregorian day of a
  Hijri date (the Bangladesh base and the institute's −1/0/+1), the Hijri academic year H = 1
  Shawwal H to the last day of Shaban H+1 (Ramadan between years), the year to propose (after a
  year: the one whose 1 Shawwal is nearest the day after it ends; with none: the one in progress,
  in Ramadan the coming one), its name "১৪৪৭–১৪৪৮ হিজরি" / "1447–1448 AH". Outside the table
  (1440–1480 AH): no proposal.
- **Web:** the year dialog (setup and the new-year wizard) proposes the Hijri year when HIJRI;
  both dates stay editable (moon sighting). `/setup/calendar` gets the choice.
- **Fees untouched:** monthly dues stay by Gregorian month. A mid-month start already works (a
  coaching year from 15 July is tested); promotion and the switch check compare start dates only.
  Limits documented in docs/calendar.md.

### 5. Demo seed

`nur-madrasa` comes from the new template (departments, the new jamats); its Hifz halaqa (HIFZ/ক)
keeps its five students and Hifz history, now in the Hifz jamat of the Hifz department. A reseed
is needed to see it locally.

## Tests

- shared: `hijri-year.test.ts` (the table's edges, adjust −1/0/+1, Shaban of 29 and 30 days, the
  proposals, the names, monthly fee periods of a Hijri year).
- db: schema-safety table list, `departments-rls.test.ts` (isolation, composite keys, CHECKs,
  grants, the template and provisioning, the setting table), madrasa-qawmi/provision updates.
- api: `departments.e2e-spec.ts` (CRUD, roles, module, class placement, audit),
  `calendar.e2e-spec.ts` (the year calendar setting, defaults per type, context).
- web: Playwright `departments.spec.ts` (create a department, place a class in it; CI only).

## Docs

docs/madrasa.md, hifz.md, calendar.md, database.md, exit.md, decisions-pending.md (QS-n),
reports/build-program.md (item 1).
