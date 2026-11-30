# Aliya madrasas

Institutes under the Bangladesh Madrasah Education Board (BMEB): Ibtedayi (classes 1–5), Dakhil
(6–10, the SSC's equivalent) and Alim (1st and 2nd year, the HSC's). Added on the owner's brief of
30 Nov 2026 (plan: [plans/aliya-madrasa.md](plans/aliya-madrasa.md); decisions AL-1 to AL-18 in
[decisions-pending.md](decisions-pending.md) → "Aliya madrasa (day run 30 Nov 2026)"). The Qawmi
type, Arabic names and the Befaq-style divisions are in [madrasa.md](madrasa.md).

**Every board rule below is a default to verify against a real Dakhil/Alim marksheet**: the
subject lists of every class, the full and pass marks, which papers combine, the groups, the 4th
subject and the grade bands. They are data: each institute edits its own copy, and nothing in the
code knows the word "Aliya" (the code scan `packages/db/test/institute-type-scan.test.ts` fails if
a type key appears in the API, the web app or the shared package; this type added no allowance).

## The ALIYA type (template data)

In [`templates.ts`](../packages/db/src/reference-data/templates.ts); provisioning copies it into
each new madrasa like any other type, and no migration was needed.

- **Labels:** the school ones: শ্রেণি / Class, বিষয় / Subject, শাখা, শিক্ষাবর্ষ, শিফট, বিভাগ /
  Group, শিক্ষার্থী, রোল (an Aliya madrasa uses school words, not jamaat and kitab).
- **Theme** MADRASA, Bangla, daily attendance, and **the Hijri date shown by default**
  (`institute_types.show_hijri`, as QAWMI; an institute switches it off under Setup → Calendar,
  [calendar.md](calendar.md)).
- **Grading:** NCTB's scheme `BD_GPA_5` (below).
- **Groups:** বিজ্ঞান / Science and মানবিক / Humanities (older Dakhil marksheets say সাধারণ /
  General) in Dakhil 9–10 and Alim. No Mujabbid or Business Studies group yet: an institute adds
  one by hand (Setup → Groups) with its subjects.

## Classes and subjects

Every class has an Arabic name (الصف الأول … الصف العاشر, العالم - السنة الأولى, العالم - السنة
الثانية). The Islamic subjects and Arabic carry Arabic names; the general subjects do not (as in the
Qawmi template). The stage is not stored (as the marhala, MP-4): it is this list.

| Stage    | Classes (code)                                   | Subjects                                                                                                                                                                                                                                                                            | Default parts |
| -------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Ibtedayi | প্রথম, দ্বিতীয় শ্রেণি (`CLASS_1`, `CLASS_2`)    | কুরআন মাজিদ ও তাজবীদ, আরবি, বাংলা, ইংরেজি, গণিত                                                                                                                                                                                                                                     | none          |
| Ibtedayi | তৃতীয়–পঞ্চম শ্রেণি (`CLASS_3`–`CLASS_5`)        | the above, plus আকাইদ ও ফিকহ, বাংলাদেশ ও বিশ্বপরিচয়, বিজ্ঞান                                                                                                                                                                                                                       | none          |
| Dakhil   | ষষ্ঠ–অষ্টম শ্রেণি (`CLASS_6`–`CLASS_8`)          | কুরআন মাজিদ ও তাজবীদ, হাদিস শরিফ, আকাইদ ও ফিকহ, আরবি (১ম ও ২য় পত্র), বাংলা, ইংরেজি, গণিত, বিজ্ঞান, বাংলাদেশ ও বিশ্বপরিচয়, তথ্য ও যোগাযোগ প্রযুক্তি                                                                                                                                | yes           |
| Dakhil   | নবম, দশম শ্রেণি (`CLASS_9`, `CLASS_10`)          | for all: কুরআন মাজিদ ও তাজবীদ, হাদিস শরিফ, আরবি (১ম ও ২য় পত্র), আকাইদ ও ফিকহ, বাংলা (১ম ও ২য় পত্র), ইংরেজি (১ম ও ২য় পত্র), গণিত, তথ্য ও যোগাযোগ প্রযুক্তি; Science: পদার্থবিজ্ঞান, রসায়ন, জীববিজ্ঞান / উচ্চতর গণিত; Humanities: ইসলামের ইতিহাস, বাংলাদেশ ও বিশ্বপরিচয়, বিজ্ঞান | yes           |
| Alim     | আলিম ১ম বর্ষ, আলিম ২য় বর্ষ (`ALIM_1`, `ALIM_2`) | for all: কুরআন মাজিদ ও তাজবীদ, হাদিস শরিফ, ফিকহ ও উসূলুল ফিকহ, আরবি, বাংলা, ইংরেজি, তথ্য ও যোগাযোগ প্রযুক্তি; Science: পদার্থবিজ্ঞান, রসায়ন, জীববিজ্ঞান / উচ্চতর গণিত; Humanities: ইসলামের ইতিহাস, বালাগাত ও মানতিক, অর্থনীতি                                                      | none          |

Arabic names of the subjects: কুরআন মাজিদ ও তাজবীদ القرآن المجيد والتجويد, হাদিস শরিফ الحديث
الشريف, আকাইদ ও ফিকহ العقائد والفقه, ফিকহ ও উসূলুল ফিকহ الفقه وأصول الفقه, আরবি اللغة العربية,
ইসলামের ইতিহাস التاريخ الإسلامي, বালাগাত ও মানতিক البلاغة والمنطق.

**Default parts (full and pass marks)** exist only for Dakhil 6–10, where the NCTB school's parts
for the same class are a reasonable start (Dakhil shares the SSC's general books and its grading):

- the general subjects get exactly NCTB's parts (classes 6–8: CQ 70 + MCQ 30, English written 100;
  9–10: Bangla and English two papers, ICT MCQ 25 + practical 25, the science subjects CQ 50 + MCQ
  25 + practical 25), pass marks 33 % of each part;
- the Islamic subjects and the Humanities group's own get NCTB's default CQ 70 + MCQ 30 (pass 23
  and 10);
- **Arabic** is one subject with a **1st paper and a 2nd paper**, written 100 each, passed on the
  two together (66 of 200; pass rule `COMBINED`), as NCTB's English.

Ibtedayi and Alim get no parts (the NCTB template has none below class 6, and there is no HSC
template to reuse): the office sets them under Exams → Setup → subject parts before the first exam,
or a later change fills them in from a real marksheet.

## Grading: GPA as NCTB

The board publishes Dakhil and Alim results on the same GPA scale as SSC and HSC, so the type uses
NCTB's `BD_GPA_5` itself, not a copy ([exams.md](exams.md) → Results): A+ 80–100 (5.00), A 70–79
(4.00), A- 60–69 (3.50), B 50–59 (3.00), C 40–49 (2.00), D 33–39 (1.00), F 0–32 (0); the GPA is
capped at 5.00, the 4th subject adds its points above 2.00, a failed compulsory subject makes the
GPA 0, and two decimals are cut, never rounded up.

- **Papers combined.** A two-paper subject has one grade and one grade point: a weak 1st paper is
  carried by a strong 2nd (25 + 45 = 70 of 200 passes with a D; on its own the 1st paper would
  fail). If a real marksheet grades each paper on its own, the institute splits the subject into
  two, or gives each paper its pass mark with pass rule `PER_COMPONENT`: both are data.
- **The 4th subject.** Biology and Higher Maths are the Science group's elective pool: each Science
  student takes one as compulsory and the other as the 4th subject (Exams → Setup → Electives and
  the 4th subject). The Humanities group has no pool in the template.
- **Groups.** A group's subjects are taken only by its students; a Humanities student never sits
  Physics or the pool.

### What the engine cannot express yet

None of these is needed by the template; each waits for a real case:

- a subject that counts in the total marks but not in the GPA;
- one GPA over two years (Alim's board result covers both years' syllabus; here each year's exams
  are their own);
- a 4th-subject threshold per group (it is per scheme; a class can have its own scheme);
- board subject codes (101, 102 …) as their own column (the subject `code` is free text).

## The demo (`aliya-madrasa`)

দারুল হুদা আলিয়া মাদ্রাসা (a made-up name): ষষ্ঠ শ্রেণি ক, দশম শ্রেণি ক (four Science, two
Humanities students) and আলিম ১ম বর্ষ ক, and a published half-yearly exam for দশম শ্রেণি in GPA mode.
Accounts and results: [demo-accounts.md](demo-accounts.md) → "The Aliya madrasa".

## Tests

- `packages/db/test/madrasa-aliya.test.ts`: the template's shape (classes, subjects, Arabic names,
  groups, the pool, Arabic's two papers, Dakhil's parts equal NCTB's), the "verify against a real
  Dakhil/Alim marksheet" markers (one per board topic in the template's comments), provisioning,
  and GPA results for a Dakhil 10 class computed from the provisioned subjects (a capped 5.00, the
  4th-subject bonus, Arabic passing only on both papers, a Humanities student, a failed compulsory
  subject, a failed 4th subject).
- `packages/db/test/institute-type-scan.test.ts`: unchanged, green.
- `apps/web/e2e/aliya.spec.ts`: the demo owner in bn at 390 px: the Hijri date, the twelve classes
  with Arabic names, and a report card with Arabic's papers, the 4th subject and GPA 5.00.

## Not yet

Board registration, candidate lists and exports; the JDC exam; Fazil and Kamil (university level);
the Mujabbid and Business Studies groups; default parts for Ibtedayi and Alim; the dashboard's
typical-exam marks (`TYPICAL_EXAMS` is keyed by type until it moves into template data, MP-31,
AL-14). No transfer certificate or testimonial preset for `ALIYA` yet (the document presets in
`document-presets.ts` give them to the NCTB schools only; an Aliya madrasa gets the ID card, admit
card and marksheet presets every type has): new rows in that file once a real Dakhil/Alim TC and
testimonial are seen ([documents.md](documents.md) → Presets per institute type).
