import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Payroll (build program item 4, docs/payroll.md → Privacy and "No live payment calls"):
// - salaries are read only by the payroll services: no other file of the API names a payroll
//   table, through a Prisma delegate (`tx.payrollRun`, `tx['payrollRun']`), a relation
//   (`include: { payrollEmployee: true }`) or raw SQL (`payroll_runs`);
// - nothing under apps/api/src/payroll can send money: no HTTP client (imported, required or
//   loaded with `import()`), no payments module, no gateway code. A payout is typed after the
//   money moved outside (4b).
const SRC = path.resolve(import.meta.dirname, '..');
const PAYROLL = 'payroll/';

export function touchesPayrollTables(code: string): boolean {
  return (
    /\.payroll[A-Z]\w*\b|\bpayroll_[a-z]\w*\b|\bpayroll[A-Z]\w*\s*:/.test(code) ||
    // A delegate named in brackets: tx['payrollRun'].
    /\[\s*['"`]payroll[A-Z_]\w*['"`]\s*\]/.test(code)
  );
}

export function sendsAnything(code: string): boolean {
  return (
    /from\s+['"](axios|node-fetch|undici|got|node:https?|https?)['"]/.test(code) ||
    /\b(require|import)\(\s*['"](axios|node-fetch|undici|got|node:https?|https?)['"]\s*\)/.test(
      code,
    ) ||
    /\bfetch\s*\(/.test(code) ||
    /from\s+['"][^'"]*\/(payments|gateways?|sms)\/[^'"]*['"]/.test(code) ||
    /\b(HttpService|\w*(Sms|Payment|Gateway)\w*(Service|Processor))\b/.test(code)
  );
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [full] : [];
  });
}

const relative = (file: string) => path.relative(SRC, file).replaceAll('\\', '/');

describe('payroll code scans', () => {
  it('only apps/api/src/payroll names a payroll table', () => {
    const touching = sources(SRC)
      .filter((file) => touchesPayrollTables(readFileSync(file, 'utf8')))
      .map(relative);
    expect(touching.length).toBeGreaterThan(0);
    expect(touching.filter((f) => !f.startsWith(PAYROLL))).toEqual([]);
  });

  it('nothing under apps/api/src/payroll can send money or a message', () => {
    const sending = sources(path.join(SRC, 'payroll'))
      .filter((file) => sendsAnything(readFileSync(file, 'utf8')))
      .map(relative);
    expect(sending).toEqual([]);
  });

  it('the scans find what they look for', () => {
    for (const sample of [
      'await tx.payrollRun.findMany()',
      'this.db.tx.payrollPayslip.findFirst({ where: { id } })',
      'SELECT net_paisa FROM payroll_payslips',
      'include: { payrollEmployee: true }',
      'select: { payrollEmployee: { select: { id: true } } }',
      "await tx['payrollRun'].findMany()",
      'const rows = await this.db.tx["payrollPayslip"].findMany();',
      'const d = tx[`payrollEmployee`];',
    ]) {
      expect(touchesPayrollTables(sample), sample).toBe(true);
    }
    for (const sample of [
      "import { PayrollModule } from './payroll/payroll.module.js';",
      'imports: [AccountsModule, PayrollModule]',
      'const payroll = true;',
    ]) {
      expect(touchesPayrollTables(sample), sample).toBe(false);
    }
    for (const sample of [
      "import axios from 'axios';",
      "import { request } from 'node:https';",
      "import { fetch } from 'undici';",
      'await fetch(url)',
      "import { PaymentsService } from '../payments/payments.service.js';",
      "import { SmsService } from '../sms/sms.service.js';",
      'constructor(private readonly gateway: GatewayAccountService) {}',
      "const { default: axios } = await import('axios');",
      'const https = await import("node:https");',
      "const got = (await import('got')).default;",
    ]) {
      expect(sendsAnything(sample), sample).toBe(true);
    }
    for (const sample of [
      "import { createHash } from 'node:crypto';",
      "import { AuditService } from '../audit/audit.module.js';",
      'const fetched = rows.length;',
      "const { createHash } = await import('node:crypto');",
    ]) {
      expect(sendsAnything(sample), sample).toBe(false);
    }
  });
});
