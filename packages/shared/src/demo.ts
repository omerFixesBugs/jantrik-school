/**
 * The public demo server (`JANTRIK_DEMO`, docs/deploy-demo.md; self-serve plan part 1): the four
 * seeded institutes, reset every night, nothing sent or charged.
 */

/** 403 for a change the demo refuses, so the shared institutes stay usable until the night. */
export const DEMO_LOCKED = 'DEMO_LOCKED';

/**
 * The seeded staff accounts' password (docs/demo-accounts.md). Public: it is in the repository,
 * and the demo server's "Try Jantrik" page uses it. Only the seed sets it (on development
 * databases and a demo server's, docs/deploy-demo.md); no application code path sets passwords.
 */
export const DEMO_STAFF_PASSWORD = 'Jantrik@2026';

/** How long the demo inbox keeps a message. */
export const DEMO_INBOX_MINUTES = 15;

/** The newest messages the demo inbox keeps, at most. */
export const DEMO_INBOX_MAX = 200;

/**
 * The seed's phone range: every demo person's number is `01` + operator + one digit + `1000` +
 * three digits (e.g. 01711000001, 01831000101). The demo inbox shows messages to these numbers
 * only; any other number gets nothing (a visitor may type a real one). Takes the E.164 form the
 * API stores (+8801…).
 */
export function isDemoSeedPhone(e164: string): boolean {
  return /^\+8801[3-9]\d1000\d{3}$/.test(e164);
}

export type DemoInstituteKey = 'shapla' | 'alo' | 'qawmi' | 'aliya';
export type DemoRoleKey = 'owner' | 'admin' | 'teacher' | 'accountant' | 'guardian';

export interface DemoAccount {
  institute: DemoInstituteKey;
  role: DemoRoleKey;
  /** Local form, as typed on the sign-in page. */
  phone: string;
  /** Staff sign in with the demo password; guardians with a code (shown in the demo inbox). */
  method: 'password' | 'code';
}

/** The "Try Jantrik" page's one-tap sign-ins (docs/demo-accounts.md has the full list). */
export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  { institute: 'shapla', role: 'owner', phone: '01711000001', method: 'password' },
  { institute: 'shapla', role: 'admin', phone: '01711000003', method: 'password' },
  { institute: 'shapla', role: 'teacher', phone: '01711000002', method: 'password' },
  { institute: 'shapla', role: 'accountant', phone: '01711000004', method: 'password' },
  { institute: 'shapla', role: 'guardian', phone: '01811000101', method: 'code' },
  { institute: 'alo', role: 'owner', phone: '01511000001', method: 'password' },
  { institute: 'alo', role: 'teacher', phone: '01511000002', method: 'password' },
  { institute: 'alo', role: 'guardian', phone: '01711000401', method: 'code' },
  { institute: 'qawmi', role: 'owner', phone: '01331000001', method: 'password' },
  { institute: 'qawmi', role: 'teacher', phone: '01331000002', method: 'password' },
  { institute: 'qawmi', role: 'accountant', phone: '01331000003', method: 'password' },
  { institute: 'qawmi', role: 'guardian', phone: '01831000111', method: 'code' },
  { institute: 'aliya', role: 'owner', phone: '01341000001', method: 'password' },
  { institute: 'aliya', role: 'teacher', phone: '01341000002', method: 'password' },
  { institute: 'aliya', role: 'guardian', phone: '01841000101', method: 'code' },
];

/** `GET /public/demo` (demo server only). */
export interface DemoInfo {
  accounts: DemoAccount[];
  /** The seeded staff password: public, in the repository and on this page. */
  password: string;
}

/** One message of `GET /public/demo/inbox` (newest first). */
export interface DemoInboxMessage {
  /** E.164. */
  to: string;
  text: string;
  /** ISO time it was "sent". */
  at: string;
}
