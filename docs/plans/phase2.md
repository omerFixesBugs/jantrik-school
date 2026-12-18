# Phase 2 queue (plan)

**Status:** the owner's queue of 18 Dec 2026. The owner pre-approved every item with the defaults
written in its section. Each item adds its section here (screens, API, tables with the RLS
checklist, tier, decisions with defaults) in the same PR that builds it, so this file grows one
section per PR.

**Scope note:** CLAUDE.md still names Phase 1 as the current phase and says "Do NOT build
transport … yet". The owner asked for item 5 (transport) on 18 Dec 2026. Its PR is built, but it
merges only after the owner confirms that transport is in scope. Updating CLAUDE.md is the
owner's (Tier C).

| #   | Item                                                                        | Tier             |
| --- | --------------------------------------------------------------------------- | ---------------- |
| 1   | Self-serve UX: setup checklist, trial banner, locked-module page            | B                |
| 2   | Exam tools part 1: question bank and paper builder                          | B                |
| 3   | Admission CRM: leads, sources, stages, follow-ups, convert                  | B                |
| 4   | Library: books with barcodes, members, issue and return, overdue list       | B                |
| 5   | Transport: vehicles, routes, stops, students per route, driver contact      | B (see the note) |
| 6   | Asset register: QR labels, location, condition, maintenance notes           | B                |
| 7a  | Recycle bin with a 30-day restore                                           | C (draft)        |
| 7b  | Support tickets from an institute to the platform                           | C (draft)        |
| 7c  | Balance sheet and cash flow from the existing ledger                        | C (draft)        |
| 8   | Plans only: SMS recharge and voice SMS; government reports; website builder | A                |

## Rules every item follows

- **Tables:** the tenant-table checklist (docs/database.md: `tenant_id`, RLS enabled and forced,
  the `tenant_isolation` policy, composite foreign keys, grants, an isolation test) and a class in
  `EXIT_TABLES` (`packages/db/src/exit/tables.ts`, docs/exit.md).
- **Gating:** every route and page belongs to a module (`@RequireModule`); a new module is free
  until the S3 billing change, like the modules before it.
- **Writes are audited;** every string is a translation key (bn, en); screens use the v3 kit;
  Bangla digits through the shared formatters, ASCII for ids, barcodes and phone numbers.
- **No money** in items 1 to 6 (no fines, no fees link, no asset values), and no real SMS.
- **No new BullMQ queue** without the owner: a new queue must join `DROPPED_QUEUES` under
  `apps/api/src/exits`, which is Tier C.
- **Decision ids** are `P2-<item>.<n>` (for example P2-4.2), so they never clash with older
  plans.
