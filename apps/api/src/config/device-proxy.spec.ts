import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExpressAdapter } from '@nestjs/platform-express';
import { describe, expect, it } from 'vitest';
import { INGEST_SERVER_LIMITS } from '../ingest/ingest.bootstrap.js';
import { parseTrustProxy } from './env.js';
import { trustsAnyClient } from './production-env.js';

// 10b (docs/deploy.md → Attendance devices): Hikvision terminals reach the receiver over HTTPS
// through Caddy, while port 4080 stays open to direct callers (ZKTeco devices, HTTP terminals).
// The receiver must believe X-Forwarded-For from Caddy's own fixed address only: never a hop
// count or a range a direct caller could come from (with Docker's userland proxy, a bridge
// gateway's address).

const root = path.resolve(import.meta.dirname, '../../../..');
const compose = readFileSync(path.join(root, 'deploy/docker-compose.prod.yml'), 'utf8');
const caddyfile = readFileSync(path.join(root, 'deploy/Caddyfile'), 'utf8');

/** A YAML key's block at this indent: its own line and every deeper line (or blank) after it. */
function yamlBlock(text: string, key: string, indent: number): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `${' '.repeat(indent)}${key}:`);
  expect(start, `${key}: at indent ${indent}`).toBeGreaterThanOrEqual(0);
  const body: string[] = [lines[start]!];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  return body.join('\n');
}

/** A Caddyfile site block, from its address line to its closing brace at the line start. */
function caddySite(address: string): string {
  const lines = caddyfile.split('\n');
  const start = lines.indexOf(`${address} {`);
  expect(start, address).toBeGreaterThanOrEqual(0);
  const end = lines.indexOf('}', start);
  return lines.slice(start, end + 1).join('\n');
}

/** The lines that are not comments. */
const code = (text: string) =>
  text
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

const NET = /\$\{DEVICE_PROXY_NET:-(\d{1,3}\.\d{1,3}\.\d{1,3})\}/g;
const defaults = [...compose.matchAll(NET)].map((m) => m[1]!);
const prefix = defaults[0]!;
const net = (last: string) => `\${DEVICE_PROXY_NET:-${prefix}}.${last}`;

const service = (name: string) => code(yamlBlock(yamlBlock(compose, 'services', 0), name, 2));
const deviceSite = () => code(caddySite('{$DEVICE_HOST}'));

/** Express's own trust function for a value, as the receiver sets it (ingest.bootstrap.ts). */
function trustFor(value: string): (address: string) => boolean {
  const app = new ExpressAdapter().getInstance<{
    set(name: string, value: unknown): void;
    get(name: string): (address: string, hop: number) => boolean;
  }>();
  app.set('trust proxy', parseTrustProxy(value));
  const fn = app.get('trust proxy fn');
  return (address) => fn(address, 0);
}

describe('the device host behind Caddy (10b): the receiver trusts exactly Caddy', () => {
  it('one default for DEVICE_PROXY_NET everywhere', () => {
    expect(defaults.length).toBeGreaterThanOrEqual(5);
    expect(new Set(defaults)).toEqual(new Set([prefix]));
  });

  it("INGEST_TRUST_PROXY is Caddy's fixed address on the device-proxy network, nothing else", () => {
    const trust = service('receiver').match(/^\s+INGEST_TRUST_PROXY: (.+)$/m)?.[1];
    expect(trust).toBe(net('2'));
    const caddy = service('caddy');
    expect(caddy.match(/^\s+device-proxy:\n\s+ipv4_address: (.+)$/m)?.[1]).toBe(net('2'));
    // Caddy stays on the default network too (the API and the web app).
    expect(caddy).toMatch(/^\s+networks:\n\s+default: \{\}\n/m);
  });

  it('the network: internal, IPv4 only, and no container but Caddy can ever hold .2', () => {
    const proxyNet = code(yamlBlock(yamlBlock(compose, 'networks', 0), 'device-proxy', 2));
    expect(proxyNet).toMatch(/^\s+internal: true$/m);
    expect(proxyNet).toMatch(/^\s+enable_ipv6: false$/m);
    expect(proxyNet).toContain(`- subnet: ${net('0/29')}`);
    expect(proxyNet).toContain(`gateway: ${net('1')}`);
    // Docker hands other containers (the receiver) addresses from this range only: .4 to .6.
    expect(proxyNet).toContain(`ip_range: ${net('4/30')}`);
  });

  it('Caddy dials the receiver by a name that exists only on the device-proxy network', () => {
    const receiver = service('receiver');
    expect(receiver).toMatch(/^\s+device-proxy:\n\s+aliases: \[device-receiver\]$/m);
    expect(receiver).toMatch(/^\s+networks:\n\s+default: \{\}\n/m);
    expect(code(compose).match(/device-receiver/g)).toHaveLength(1);
    expect(deviceSite().match(/reverse_proxy .+/g)).toEqual([
      'reverse_proxy device-receiver:4080 {',
    ]);
  });

  it('the value passes the production check and trusts Caddy alone', () => {
    const value = `${prefix}.2`;
    expect(trustsAnyClient(value)).toBe(false);
    const trusted = trustFor(value);
    expect(trusted(value)).toBe(true);
    expect(trusted(`::ffff:${value}`)).toBe(true);
    for (const other of [
      `${prefix}.1`, // the network's gateway (the userland proxy's address on it)
      `${prefix}.4`, // the receiver's own range
      '172.17.0.1', // docker0
      '172.18.0.1', // a compose default network's gateway
      '127.0.0.1',
      '203.0.113.9', // a direct caller on port 4080
      '2001:db8::9',
    ]) {
      expect(trusted(other), other).toBe(false);
    }
    // Why never a hop count: it trusts whoever connects, a direct caller's own X-Forwarded-For
    // included.
    expect(trustFor('1')('203.0.113.9')).toBe(true);
  });
});

describe('the device host in the Caddyfile (10b)', () => {
  it('only /hik/* goes to the receiver, its path untouched; anything else is 404', () => {
    const site = deviceSite();
    expect(site.match(/^\s+handle\b.*$/gm)?.map((l) => l.trim())).toEqual([
      'handle /hik/* {',
      'handle {',
    ]);
    // 10a checks the digest's uri against the request's own path: nothing may change it.
    expect(site).not.toMatch(/\b(uri|rewrite|strip_prefix|handle_path)\b/);
    expect(site).toMatch(/handle \{\n\s+respond 404\n\s+\}/);
    // Above the receiver's own 2 MB cap (INGEST_MAX_DRAIN_BYTES), which answers 413 itself.
    expect(site).toMatch(/request_body \{\n\s+max_size 4MB\n\s+\}/);
  });

  it("drops an idle connection to the receiver before the receiver's own keep-alive does", () => {
    // A POST written on a connection the receiver is closing gets a 502 and is not retried: the
    // event is lost. So Caddy's idle limit stays under the receiver's keepAliveTimeout.
    const keepalive = deviceSite().match(
      /reverse_proxy device-receiver:4080 \{\n\s+transport http \{\n\s+keepalive (\d+)s\n\s+\}\n\s+\}/,
    )?.[1];
    expect(keepalive).toBeDefined();
    expect(Number(keepalive) * 1000).toBeLessThan(INGEST_SERVER_LIMITS.keepAliveTimeout);
  });

  it('no HSTS or compression for terminals; no trusted proxies', () => {
    expect(deviceSite()).not.toMatch(/import common|Strict-Transport-Security|encode/);
    // Without trusted_proxies Caddy replaces any X-Forwarded-For a client sends.
    expect(code(caddyfile)).not.toMatch(/trusted_proxies/);
  });
});

describe("Caddy's logs carry no path and no request header (keys, codes, tokens)", () => {
  it('no access log in any site; its own lines (errors) drop the URI and every request header', () => {
    const lines = code(caddyfile).split('\n');
    // The global options: the first block, before the snippet and the sites.
    const global = lines.slice(0, lines.indexOf('}') + 1).join('\n');
    expect(global.startsWith('{\n')).toBe(true);
    expect(global).toContain(
      [
        '\tlog default {',
        '\t\tformat filter {',
        '\t\t\twrap json',
        '\t\t\tfields {',
        '\t\t\t\trequest>uri delete',
        '\t\t\t\trequest>headers delete',
        '\t\t\t}',
        '\t\t}',
        '\t}',
      ].join('\n'),
    );
    // That is the only `log` anywhere: no site has an access log.
    expect(code(caddyfile).match(/^\s*log\b.*$/gm)).toEqual(['\tlog default {']);
  });
});

/**
 * What deploy/compose.sh says about a settings file. The file also holds a password that is too
 * short, so the script always stops before it runs docker: only its own checks run.
 */
function composeShProblems(lines: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'jantrik-compose-sh-'));
  try {
    const file = path.join(dir, '.env.prod');
    writeFileSync(file, [...lines, 'TOO_SHORT_PASSWORD=x', ''].join('\n'));
    const run = spawnSync(
      'sh',
      [path.join(root, 'deploy/compose.sh').replaceAll('\\', '/'), 'config'],
      {
        env: { ...process.env, JANTRIK_ENV_FILE: file.replaceAll('\\', '/') },
        encoding: 'utf8',
      },
    );
    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).toContain('TOO_SHORT_PASSWORD is shorter than 24 characters');
    return run.stderr;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('compose.sh refuses a DEVICE_HOST that would stop Caddy (and the whole site with it)', () => {
  const domains = (device: string) => [
    'APP_DOMAIN=app.jantrik.test',
    'PLATFORM_DOMAIN=platform.jantrik.test',
    `DEVICE_HOST=${device}`,
  ];

  it("the app's or the platform's own name: two Caddy sites with one name", () => {
    for (const device of [
      'app.jantrik.test',
      'APP.Jantrik.Test',
      'app.jantrik.test.',
      'platform.jantrik.test',
      '"platform.jantrik.test"',
    ]) {
      expect(composeShProblems(domains(device)), device).toContain(
        'DEVICE_HOST must be a name of its own',
      );
    }
  });

  it('a port or a path: Caddy would serve that port, or refuse the address', () => {
    for (const device of ['device.jantrik.test:4080', 'device.jantrik.test/hik', '2001:db8::7']) {
      expect(composeShProblems(domains(device)), device).toContain(
        'DEVICE_HOST must be a host name or an IPv4 address',
      );
    }
  });

  it('a name of its own, or an IPv4 address, passes', () => {
    for (const device of ['device.jantrik.test', 'DEVICE.jantrik.test', '203.0.113.10']) {
      expect(composeShProblems(domains(device)), device).not.toContain('DEVICE_HOST');
    }
  });
});
