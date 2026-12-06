# Competitor feature matrix (the build program's spec)

**Read 6 Dec 2026** from the products' public pages (sources at the end). Only features and
workflows were taken, in our own words; no text, design or code was copied. A feature named on a
page without detail is marked "named". This matrix is the spec for the build program
([reports/build-program.md](../reports/build-program.md)); the last column says which program
item builds the gap.

**Products:** **SQ** Sabaq (madrasa software, Qawmi and Hifz first); **BE** Bench Education
(Walton Digi-Tech); **ES** eShkul; **PS** Pipilika Soft; **SK** Shikkha (shikkha.io). **EdunoX**
could not be read: its domain is parked and its directory listing refused the request, so it is
left out rather than guessed.

**Jantrik:** **Have** (built), **Partial** (part of it is built; the note says what is missing),
**Missing**. "Program" is the item number of the owner's build program of 6 Dec 2026; "later"
means outside it.

## 1. Qawmi structure and calendar

| Feature                                                                  | Who has it           | Jantrik                                                                                                     | Program |
| ------------------------------------------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------- | ------- |
| Departments (Hifz, Nazera, Nurani/Maktab, Kitab) grouping the jamats     | SQ                   | Partial: QAWMI has kitab jamats and one Hifz jamat, no departments, no Nazera or Nurani jamats (MP-1, MP-4) | 1       |
| Jamat-wise student lists, teacher per kitab                              | SQ                   | Have (classes, sections, `section_subject_teachers`)                                                        | —       |
| Hifz tracker tied to the Hifz jamat (admin marks which classes are Hifz) | SQ                   | Have (`tracks_hifz` on a class); wording to fix ("Hifz" shown where "class" belongs)                        | 1       |
| Hijri academic year (Shawwal to Shaban)                                  | none found           | Missing (Hijri date shown beside the Gregorian one only)                                                    | 1       |
| Arabic names of classes, kitabs and grades                               | SQ                   | Have                                                                                                        | —       |
| Arabic (and English) names of students and parents                       | SQ (for board forms) | Missing                                                                                                     | 7       |
| Branches and shifts, each with its own and a combined report             | SQ (optional), ES    | Partial: a branch table exists; no per-branch screens                                                       | later   |
| All labels editable, three languages (Bangla, English, Arabic)           | SQ                   | Partial: labels per institute (`tenant_labels`); Bangla and English, Arabic later                           | later   |

## 2. Hifz register

| Feature                                                                       | Who has it | Jantrik                                                          | Program |
| ----------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------- | ------- |
| Daily sabaq, sabqi, amukhta with para and page                                | SQ         | Have                                                             | —       |
| Mistakes per lesson                                                           | SQ         | Have (mistakes and stumbles)                                     | —       |
| Lokma (prompts) counted                                                       | SQ         | Partial: "stumbles" only; no lokma column                        | 5       |
| Daily tilawat and remarks                                                     | SQ         | Partial: a note per lesson; no tilawat record                    | 5       |
| Weekly shabina (paras set, paras recited, lokma), Saturday to Friday          | SQ         | Missing                                                          | 5       |
| Monthly report (days present, sabaq days, mistakes, lokma, last sabaq), print | SQ         | Missing (the para map, pace and the last 30 days on screen only) | 5       |
| Blank Hifz form and class/week printouts with the ustad's signature line      | SQ         | Missing                                                          | 5       |
| No future dates; yesterday shown faintly for reference                        | SQ         | Have (today and the edit window; "where the last one ended")     | —       |
| Entry on the phone with no signal, synced later                               | SQ         | Have (drafts on the phone)                                       | —       |
| Guardian view (switchable by the madrasa)                                     | SQ         | Have (always on when HIFZ is on)                                 | 5       |
| Hifz tests with merit lists                                                   | SQ         | Partial: through exams (an oral Hifz subject)                    | later   |
| Para map, pace and projection                                                 | none found | Have (Jantrik only)                                              | —       |

## 3. Daily lesson evaluation

| Feature                                                             | Who has it | Jantrik | Program |
| ------------------------------------------------------------------- | ---------- | ------- | ------- |
| Month grid per class, subject and book: students down, dates across | SQ         | Missing | 2       |
| Four marks (good, average, weak, absent), renamable by the madrasa  | SQ         | Missing | 2       |
| No future dates                                                     | SQ         | Missing | 2       |
| Monthly and yearly totals per student                               | SQ         | Missing | 2       |
| Monthly printout with signature lines (class teacher, head)         | SQ         | Missing | 2       |
| Guardian view of the month and year, per subject                    | SQ         | Missing | 2       |
| Daily result by SMS or WhatsApp at a set time                       | SQ         | Missing | later   |
| Entry offline on the phone                                          | SQ         | Missing | 2       |

## 4. Board exams (Befaq and other Qawmi boards)

| Feature                                                                                     | Who has it | Jantrik | Program |
| ------------------------------------------------------------------------------------------- | ---------- | ------- | ------- |
| Board setup: name, address (Bangla and Arabic), logo, the madrasa's Ilhaq number            | SQ         | Missing | 7       |
| Markaz (centre) and fees per year and marhala; fees for information, not student dues       | SQ         | Missing | 7       |
| Register candidates from the class's student list, with a serial number                     | SQ         | Missing | 7       |
| Arabic and English names of student, father and mother; birth date and registration number  | SQ         | Missing | 7       |
| Printable registration forms (all, selected, a serial range), candidate list with fee total | SQ         | Missing | 7       |
| Blank form, consent letter, markaz nomination, Ilhaq application                            | SQ         | Missing | later   |

## 5. Accounts

| Feature                                                           | Who has it                 | Jantrik                                                                          | Program |
| ----------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------- | ------- |
| Daily income and expense by head, cash in hand and in bank        | SQ, BE (named), SK         | Partial: fee collections and fund movements only; no general expense entry       | 3       |
| Chart of accounts                                                 | SQ (optional)              | Missing                                                                          | 3       |
| Vouchers: receipt, payment, journal, contra                       | SQ (optional)              | Missing                                                                          | 3       |
| Cash book, bank book, day book, ledger                            | SQ, ES (ledger, cash book) | Missing                                                                          | 3       |
| Trial balance                                                     | SQ                         | Missing                                                                          | 3       |
| Income and expense statement (for the committee)                  | SQ, BE, SK                 | Missing                                                                          | 3       |
| Balance sheet                                                     | SQ, ES                     | Missing                                                                          | later   |
| Funds kept apart (general, lillah boarding, zakat) with transfers | SQ                         | Partial: donation funds with transfers and payouts; not tied to a general ledger | 3       |
| A fund cannot go below zero                                       | SQ                         | Have (donation funds)                                                            | —       |
| Fees and donations post into the books                            | SQ                         | Missing                                                                          | 3       |
| Collection by user, daily closing                                 | SQ                         | Have (fee counter daily closing)                                                 | —       |
| Opening balances                                                  | SQ                         | Missing                                                                          | 3       |
| Fixed assets with depreciation, year closing                      | SQ, ES                     | Missing                                                                          | later   |
| Event (mahfil) income and expense                                 | SQ                         | Missing (a fund or an account head would cover it)                               | 3       |
| Loans and shop credit                                             | SQ                         | Missing                                                                          | later   |

## 6. Donors and monthly chanda

| Feature                                                | Who has it | Jantrik                                       | Program |
| ------------------------------------------------------ | ---------- | --------------------------------------------- | ------- |
| Donor list and profiles                                | SQ         | Have                                          | —       |
| Donations with receipts, voids, zakat and lillah funds | SQ         | Have                                          | —       |
| Regular (monthly) donors with an amount and dues       | SQ         | Missing                                       | 6       |
| Monthly donor list, several receipts printed at once   | SQ         | Missing                                       | 6       |
| Collector receipt books: stock, issue, return          | SQ         | Missing                                       | 6       |
| Donor-wise report                                      | SQ         | Partial: fund statements; no per-donor report | 6       |
| Orphan and poor students list, sponsors and their dues | SQ         | Missing                                       | later   |
| Donor SMS                                              | none found | Missing (MD-11)                               | later   |

## 7. Staff, salary and leave

| Feature                                  | Who has it         | Jantrik                          | Program |
| ---------------------------------------- | ------------------ | -------------------------------- | ------- |
| Monthly salary, payslip, salary register | SQ, BE, ES, PS, SK | Missing (plan: plans/payroll.md) | 4       |
| Advances, loans, bonus, deductions       | SQ                 | Missing                          | 4       |
| Increments (pay-rise list)               | SQ                 | Missing                          | 4       |
| Attendance and leave counted for pay     | SQ                 | Partial: staff attendance only   | 4       |
| Which fund pays the salary               | SQ (fund accounts) | Missing                          | 4       |
| Staff self-service: own payslips         | SQ, PS             | Missing                          | later   |
| Staff leave applications and approval    | SQ, BE, PS, SK     | Missing                          | 10      |
| Staff attendance from devices            | SQ, BE, PS, SK     | Have                             | —       |

## 8. Boarding

| Feature                                                  | Who has it | Jantrik                                    | Program |
| -------------------------------------------------------- | ---------- | ------------------------------------------ | ------- |
| Rooms and seats                                          | SQ, PS, SK | Have                                       | —       |
| Meals per student and day (absences), kitchen count      | SQ         | Have                                       | —       |
| Monthly boarding bill per student                        | SQ         | Have (boarding and meal dues through fees) | —       |
| Daily bazar and expense entries with a photo of the memo | SQ         | Missing                                    | 8       |
| Meal rate from the month's expenses divided by meals     | SQ         | Missing                                    | later   |
| Health register                                          | SQ         | Missing                                    | later   |

## 9. Teaching: routine, homework

| Feature                                                  | Who has it     | Jantrik                                 | Program |
| -------------------------------------------------------- | -------------- | --------------------------------------- | ------- |
| Class routine (timetable) and a teacher's weekly routine | SQ, BE, ES, SK | Missing (exam routines only)            | 9       |
| Teacher and room conflict checks                         | none found     | Missing                                 | 9       |
| Homework / class diary, guardian view                    | SQ, BE, SK     | Missing (plan: plans/homework-diary.md) | 10      |

## 10. Core (students, attendance, fees, exams, documents, messages)

| Feature                                                             | Who has it        | Jantrik                                               | Program |
| ------------------------------------------------------------------- | ----------------- | ----------------------------------------------------- | ------- |
| Online admission, admission test, merit list                        | SQ, ES, PS, SK    | Have                                                  | —       |
| Student and guardian records, Excel import                          | all               | Have                                                  | —       |
| Promotion (whole class or one by one)                               | SQ, ES            | Have                                                  | —       |
| Graduates (fareghin) list with follow-up                            | SQ                | Missing                                               | later   |
| Attendance on the phone, absent SMS                                 | SQ, ES, SK        | Have                                                  | —       |
| Fingerprint, card and face devices (ZKTeco)                         | SQ, BE, SK        | Have                                                  | —       |
| Fees: heads, dues, fines, concessions, receipts (A5, 80 mm)         | SQ, ES, PS, SK    | Have                                                  | —       |
| Online fees (SSLCommerz), bKash/Nagad                               | SQ, PS, SK, ES    | Have                                                  | —       |
| Exams: grading as data, tabulation, report cards, result SMS        | SQ, ES, PS, SK    | Have                                                  | —       |
| Seat plan, admit cards, exam routine                                | SQ, SK            | Have                                                  | —       |
| ID cards, TC, testimonial                                           | SQ, SK            | Have (with public QR verification, which none showed) | —       |
| Notices and SMS broadcasts                                          | all               | Have                                                  | —       |
| Guardian portal on the phone                                        | all               | Have (web, SMS code); a store app later               | later   |
| WhatsApp messages                                                   | SQ                | Missing                                               | later   |
| Audit log, full data export                                         | SQ (activity log) | Have                                                  | —       |
| Library                                                             | SQ, ES, PS, SK    | Missing                                               | later   |
| Transport                                                           | SQ, PS, SK        | Missing (out of phase 1 by CLAUDE.md)                 | later   |
| Institute website                                                   | SQ, SK, PS        | Missing                                               | later   |
| Student savings, inventory, discipline, question bank, online exams | SQ, SK, BE        | Missing                                               | later   |

## What the matrix says

- **For Qawmi madrasas the gaps are the program's items 1–8**: departments and the Hijri year,
  daily lesson evaluation, accounts, salary, the full Hifz register, monthly chanda, board
  registration and the bazar ledger. Sabaq has all of them; the school products have none of the
  madrasa ones.
- **For schools the gaps are routine, homework, leave and salary** (items 4, 9, 10), which every
  school product lists, and library and accounts reports.
- **Where Jantrik is ahead:** public QR verification of issued papers, the Hifz para map with pace
  and projection, phone drafts that survive a lost connection, a full data export and exit.
- **Prices seen** (for the owner's information): Sabaq 500 Tk a month or 5,000 a year plus a
  one-time setup of 2,000–5,000, optional modules on request; Shikkha 2,000–4,000 Tk a month by
  tier plus setup; Bench 8–16 Tk per student a month.

## Sources (read 6 Dec 2026)

- Sabaq: https://sabaaq.com/ , https://sabaaq.com/qawmi-madrasa-software/ ,
  https://sabaaq.com/hifz-madrasa-software/ , https://sabaaq.com/pricing/ ,
  https://sabaaq.com/features/ , https://sabaaq.com/features/daily-lesson-evaluation/ ,
  https://sabaaq.com/features/hifz-tracking/ , https://sabaaq.com/features/accounts/ ,
  https://sabaaq.com/features/boarding/ , https://sabaaq.com/features/hr-payroll/ ,
  https://sabaaq.com/features/board-exam/
- Bench Education: https://www.waltondigitech.com/solution/software/bench-education (module names
  only)
- eShkul: https://eshkul.com , https://eshkul.com/home/Feature
- Pipilika Soft: https://pipilikasoft.com/best-school-management-software-in-bangladesh/
- Shikkha: https://shikkha.io
- EdunoX: https://edunox.com (parked domain), https://www.goodfirms.co/software/edunox (refused):
  not read
