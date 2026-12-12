# Students

Most student rules live with the work that uses them: admission ([admission.md](admission.md)),
promotion and leaving ([promotion.md](promotion.md)), documents ([documents.md](documents.md)).
This page holds what belongs to the student list itself.

## Excel lists for government forms (workload item 4, 13 Dec 2026)

**সরকারি তালিকা** on the student list opens `/students/exports` (OWNER and ADMIN; gated by CORE,
like the list). Pick a year (the current one by default), and for the student lists a class and
section (none: everyone; the stipend list takes one class at a time, 400 `CLASS_REQUIRED`
otherwise, since it reads a year's attendance per student). Each list downloads as an `.xlsx` from
`GET /roster-exports/:kind?academicYearId&classLevelId&sectionId` (`Cache-Control: no-store`):

| Kind                 | One row per                 | Columns (draft)                                                                                                                                                        |
| -------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `board-registration` | student (SSC/HSC board)     | ID, class, section, group, roll, names in English and Bangla, both parents' names in both, date of birth, gender, religion, birth registration, mobile, both addresses |
| `stipend`            | student (upobritti)         | ID, class, section, roll, names, gender, date of birth, birth registration, parents' names, the primary guardian's name and mobile, the year's attendance %, address   |
| `banbeis`            | class (the whole institute) | sections, total, boys, girls, other gender, not recorded, then each religion and not recorded                                                                          |

- **Only what Jantrik already holds.** No new fields and no new tables: names, parents, birth
  details and addresses from the student; the group from the enrolment's study group; the mobile
  from the primary guardian (local `01…` form). Values are as the forms are filled in: dates
  DD/MM/YYYY, gender and religion in English, IDs in ASCII digits, every cell but the attendance
  % as text so Excel keeps leading zeros. A guardian a list did not name (the generated
  "…-এর অভিভাবক") leaves the name blank.
- **Who is listed:** the year's enrolments of students still on the register on the year's last
  day so far (today, or its end once over): a student who dropped out or transferred is on no
  list and in no count; a past year keeps its graduates (they left on its last day). Order: class,
  section, roll. BANBEIS counts each class by its id, with the year's active sections of it.
- **Attendance** is the year's so far (its start to today, or to its end once it is over),
  through the attendance module's own service, and only when the institute has ATTENDANCE on;
  otherwise the column is empty. That is why the lists are their own module
  (`RosterExportsModule`, `apps/api/src/students/roster-exports.ts`): the attendance module
  imports the students module.
- **Every layout is a draft (verify against a real sample).** The board's, the stipend office's
  and BANBEIS's own sheets change by year and by board; the page says so above the lists, and
  every file opens on a README sheet that says so before the list itself. Columns and headers
  (Bangla / English) live in `packages/shared/src/roster-exports.ts`, so adjusting one to a real
  sample is a one-file change.
