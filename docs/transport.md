# Transport (phase 2 item 5)

**In scope:** the owner approved transport on 20 Dec 2026 (CLAUDE.md, #172).

Module `TRANSPORT`: its own key since the owner's decision of 20 Dec 2026
([plans/phase2.md](plans/phase2.md) → Module keys, P2-MK.5), switched on by the platform and
priced in its plan. Plan and decisions P2-5.1 to P2-5.9: [plans/phase2.md](plans/phase2.md) → "Item 5.
Transport". API:
[`apps/api/src/transport`](../apps/api/src/transport). Web:
[`apps/web/src/app/(app)/transport`](<../apps/web/src/app/(app)/transport>) and
[`apps/web/src/components/transport`](../apps/web/src/components/transport). Rules, views and
request schemas: [`packages/shared/src/transport.ts`](../packages/shared/src/transport.ts) and
`transport-schema.ts`. Tables and RLS: [database.md](database.md) → "Transport".

The owner's words (phase 2, item 5): "Transport (Tier B): vehicles, routes, stops, students per
route, driver contact. No fees link yet."

## Terms and model

- **Vehicle** (`transport_vehicles`): the registration number as typed and its match key (Bangla
  digits as ASCII, upper case, without spaces, hyphens and dots: "ঢাকা মেট্রো-ব ১১-২২৩৩" and
  "ঢাকা মেট্রো ব 112233" are one vehicle), kind (BUS, MINIBUS, MICROBUS, VAN, CNG, OTHER), seats
  for students (1–100), the driver's name and mobile, an optional helper with a mobile, a note.
  Turned off, never deleted. The driver is a contact, not an account.
- **Route** (`transport_routes`): a name (unique among active routes, case aside), an optional
  short code, an optional vehicle (one vehicle may serve several routes), a note. Turned off,
  never deleted.
- **Stop** (`transport_stops`): a route's stop in order, with an optional landmark, morning
  pickup and afternoon drop time (`HH:MM` on the institute's clock). Turned off stops sit after
  the active ones; turned on again, a stop goes to the end of the order.
- **Assignment** (`transport_assignments`): a student riding from one stop of one route from a
  date. At most one open assignment per student. A move closes it (`MOVED`, its last day the day
  before the move's date) and opens another; "remove from transport" closes it (`REMOVED`).
  Nothing is deleted: the student's history only grows.

## Who may do what

- **OWNER/ADMIN**: everything below, the guardians' phones on the roster, its print and its CSV.
- **Every other staff role** (TEACHER, ACCOUNTANT, STAFF): read the routes, stops, rosters
  (without guardians' phones), vehicles with the drivers' phones, and a student's route.
- **A guardian**: their own child's current route, stop, times, vehicle number, and the driver's
  and helper's names and phones (tap to call) on the child's card on the dashboard. Nothing for a
  child who left; 404 for anyone else's child.
- **A deactivated student**: only OWNER/ADMIN see their stop and rides (404 for everyone else;
  stricter than the student's page, which still shows other staff their basics) and find them on
  the route page among students who left, to end the ride; their open ride still counts in the
  seats until it ends; the guardian's card is 404.
- Students see nothing new.

## The rules

- **Dates (P2-5.5):** an assignment, a move or a removal takes effect today or up to 30 days back
  (422 `START_DATE` with the window), never before the open assignment's first day, and a new
  ride never before the day after the last day of the student's closed rides, so rides never
  overlap (422 `START_DATE` with the students, alone or in a batch).
- **Who rides (P2-5.5):** only students enrolled this year and still here (ACTIVE) are assigned
  (422 `NOT_ENROLLED` with their ids). At most 100 at once, all to one stop. A student already on
  that stop is left as is; one on another stop is moved.
- **Capacity (P2-5.6):** the open assignments on a vehicle's active routes against its seats
  (students who left count until their assignment is closed). Assigning more, giving a route with
  students a vehicle, opening a route again, or lowering the seats below the riders is 409
  `VEHICLE_FULL` (`seats`, `riders`, `adding`) unless OWNER/ADMIN confirm; the confirmation is in
  the audit row (`overCapacity`). A route without a vehicle has no limit.
- **Turning off:** a vehicle used by an active route (409 `VEHICLE_IN_USE`), a route with students
  (409 `ROUTE_IN_USE`) and a stop with students (409 `STOP_IN_USE`) are not turned off. A route is
  given only an active vehicle (422 `VEHICLE_INACTIVE`); nobody is assigned to a stop or a route
  that is off (422 `STOP_INACTIVE`).
- **Duplicates:** a vehicle's number (409 `VEHICLE_DUPLICATE` with the existing one) and an active
  route's name (409 `ROUTE_DUPLICATE`).
- **Locks:** the name locks (`vehicle-numbers`, `route-names`), then each student's advisory lock
  (by id), then the route's and the stop's rows (`FOR SHARE` on assigning, `FOR UPDATE` on
  changing them), then the vehicle's advisory lock for its seats. Two offices assigning one
  student at once leave one open assignment; two filling a vehicle's last seat get one 200 and
  one 409.
- **Audit:** every write (`transport_vehicle`, `transport_route`, `transport_stop`,
  `transport_assignment`).

## Screens

One sidebar item, "পরিবহন" / "Transport" (group Academic, module TRANSPORT, every staff role).

- `/transport`: the routes with their vehicle, stops, riders and seats taken (in red when over);
  OWNER/ADMIN add a route (and land on its page).
- `/transport/vehicles`: the vehicles with their kind, seats taken, routes, the driver and the
  helper (tap to call); OWNER/ADMIN add and change them (the over-seats confirmation when the
  seats go below the riders).
- `/transport/routes/[id]`: the vehicle and its crew, the stops in order (OWNER/ADMIN add, change,
  move up or down, turn off), the students stop by stop (a link to each student's page; the
  guardian's phone for OWNER/ADMIN; "Remove" with the date they stop riding), students who left
  apart; "Add students", "Print for the driver" and the CSV.
- `/transport/routes/[id]/assign` (OWNER/ADMIN): the stop, the first day, a class and section
  picker in the institute's own words (`useLabel`) or a search by name or number; each student
  shows where they ride now; the over-seats confirmation.
- `/transport/routes/[id]/print`: A4 portrait for the driver: the institute, the route, the
  vehicle and crew, the date, and stop by stop the students (class, section and roll; the
  guardian's phone for OWNER/ADMIN) with a tick column.
- The student's page: a "Transport" card (every staff role): the route (a link), the stop and its
  times, the vehicle and driver, since when, and the earlier routes. Its own chunk.
- The guardian's dashboard: a transport line on the child's card (route, stop, times, vehicle,
  driver and helper to call). Its own chunk; nothing for a child who does not ride.
- **While TRANSPORT is off:** every route below answers 403 "Module not enabled" (the guardian's
  card too); the sidebar has no "পরিবহন" item and every `/transport` page shows the locked-module
  page to a staff role (the owner may ask Jantrik for a trial); a student's page has no transport
  card and a guardian's child card no transport line. Nothing is deleted: on again, the vehicles,
  routes, stops and rides are as they were. The institute's full export still has the tables.

## API

All under `@RequireModule('TRANSPORT')`, the guardian's route too.

Every staff role: `GET /transport/vehicles`, `GET /transport/routes`, `GET /transport/routes/:id`,
`GET /transport/students/:id`. OWNER/ADMIN: `POST /transport/vehicles`,
`PATCH /transport/vehicles/:id`, `POST /transport/routes`, `PATCH /transport/routes/:id`,
`POST /transport/routes/:id/stops`, `PUT /transport/routes/:id/stops/order`,
`PATCH /transport/stops/:id`, `GET /transport/routes/:id/roster.csv?locale=`,
`GET /transport/classes`, `GET /transport/candidates?classLevelId|sectionId|q`,
`POST /transport/assignments`, `POST /transport/assignments/:id/end`. Guardian:
`GET /me/children/:id/transport`.

A route's page, its print and its CSV list at most 2000 students (`TRANSPORT_LIMITS.rosterRows`,
the first to ride kept): `truncated` on the page (a note says the counts are whole) and
`X-Rows-Truncated: true` on the CSV when more ride.

The CSV: UTF-8 with a BOM, CRLF, stop by stop (stop no., stop, pickup, drop, student, student no.,
class, section and roll in the institute's words, guardian's phone as 01XXX-XXXXXX, from), cells
that start like a formula escaped by `toCsv`.

## Demo data

Shapla (`packages/db/src/seed/demo-transport.ts`): a bus (ঢাকা মেট্রো-ব ১১-২২৩৩, 40 seats, a
driver and a helper) and a microbus (12 seats), the Mirpur route (four stops) and the Mohammadpur
route (three stops) with times, and ten students riding: Tasnim and Tahmid (the demo guardian
01811000101's children) on the Mirpur route's first stop, Arpita and seven of class 6 ক; one
moved routes ten days before the seed day (for the history). Rafi Ahmed (9 ক roll 2) is off
transport: the Playwright spec assigns him.

## Tests

- `packages/shared/src/transport.test.ts`: the number's match key, the date window, the day
  before, capacity, the stop order.
- `packages/db/test/transport-rls.test.ts`: isolation, composite keys (an assignment's route is
  its stop's), grants (no DELETE; history columns), one open assignment per student, active route
  names, vehicle numbers, every CHECK.
- `apps/api/test/transport.e2e-spec.ts`: who may do what, vehicles and their numbers typed many
  ways, routes and stops (order, off and on again), assigning (not enrolled, another institute's
  student, already there), the date window, moves with their history, capacity and its confirmed
  override (audited), lowering seats, giving a route a vehicle, what is not turned off, the roster
  (order, phones for the office only, students who left apart and removed), the CSV (labels,
  formula-safe), the picker, the guardian's card (own child, another's, one who left), a
  deactivated student (OWNER/ADMIN only, the ride ended), institutes apart, and the races (one
  student to two stops at once, the last seat).
- `apps/web/e2e/transport.spec.ts`: a vehicle (its phone typed in Bangla digits) → a route with
  two stops → Rafi assigned by search → the roster, his page and the driver's print → his
  guardian's card (one sign-in each).

## Left for later

- **The fees link** (a transport fee per route or stop): money, Tier C.
- **GPS or live tracking**, **SMS to guardians**, **bus attendance**, **trips with dates**,
  **fuel and maintenance** (money), **driver accounts** (P2-5.9).
- **Moving one student from the route page** in one step (today: add them on the other stop,
  which moves them).
