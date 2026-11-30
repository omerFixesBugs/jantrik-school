import { createServer, type Socket } from 'node:net';
import type * as AdapterPg from '@prisma/adapter-pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPrismaClient } from '../src/index.js';
import { INGEST_URL } from './env.js';

/** What each PrismaPg was built with (the real adapter still does the work). */
const configs = vi.hoisted(() => [] as unknown[]);
vi.mock('@prisma/adapter-pg', async (importOriginal) => {
  const real = await importOriginal<typeof AdapterPg>();
  class RecordingPrismaPg extends real.PrismaPg {
    constructor(...args: ConstructorParameters<typeof real.PrismaPg>) {
      configs.push(args[0]);
      super(...args);
    }
  }
  return { ...real, PrismaPg: RecordingPrismaPg };
});

/** Every connection starts at READ COMMITTED (MD-31), whatever the server, database or role say. */
const READ_COMMITTED = String.raw`-c default_transaction_isolation=read\ committed`;

interface Params {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  options?: string;
}

/**
 * The pool config createPrismaClient builds for `connectionString` (with PGOPTIONS set to `env`
 * meanwhile), and what node-postgres makes of it: the parameters a client of that pool would
 * connect with (its own merge of the string, the config and PGOPTIONS).
 */
function sentBy(connectionString: string, env?: string): { config: unknown; params: Params } {
  const saved = process.env['PGOPTIONS'];
  if (env === undefined) delete process.env['PGOPTIONS'];
  else process.env['PGOPTIONS'] = env;
  try {
    configs.length = 0;
    createPrismaClient(connectionString);
    expect(configs).toHaveLength(1);
    const config = configs[0];
    const client = new pg.Client(config as pg.ClientConfig) as unknown as {
      connectionParameters: Params;
    };
    return { config, params: client.connectionParameters };
  } finally {
    if (saved === undefined) delete process.env['PGOPTIONS'];
    else process.env['PGOPTIONS'] = saved;
  }
}

describe('createPrismaClient pool options', () => {
  it("passes the connection string and READ COMMITTED by default (node-postgres' own defaults otherwise)", () => {
    configs.length = 0;
    createPrismaClient('postgresql://u:p@127.0.0.1:1/x');
    expect(configs).toEqual([
      { connectionString: 'postgresql://u:p@127.0.0.1:1/x', options: READ_COMMITTED },
    ]);
  });

  it("keeps the connection string's own options (node-postgres prefers them) and adds READ COMMITTED after them", () => {
    const { params } = sentBy('postgresql://u:p@127.0.0.1:1/x?options=-c%20search_path%3Dpublic');
    expect(params).toMatchObject({
      host: '127.0.0.1',
      port: 1,
      database: 'x',
      user: 'u',
      options: `-c search_path=public ${READ_COMMITTED}`,
    });
  });

  // Review round 1 of #67 (N2): what node-postgres itself reads, for strings the WHATWG URL parser
  // refuses (an empty host, the socket in ?host=) and for an empty options.
  it('a socket URL (empty host) with its own options: both kept, READ COMMITTED last', () => {
    const { params } = sentBy(
      'postgresql://u:p@/db?host=/var/run/postgresql&options=-c%20default_transaction_isolation%3Dserializable',
    );
    expect(params).toMatchObject({
      host: '/var/run/postgresql',
      database: 'db',
      user: 'u',
      options: `-c default_transaction_isolation=serializable ${READ_COMMITTED}`,
    });
  });

  it('an empty options in the URL counts as none: PGOPTIONS is kept, READ COMMITTED added', () => {
    expect(
      sentBy('postgresql://u:p@127.0.0.1:1/x?options=', '-c work_mem=8MB').params.options,
    ).toBe(`-c work_mem=8MB ${READ_COMMITTED}`);
    expect(sentBy('postgresql://u:p@127.0.0.1:1/x?options=').params.options).toBe(READ_COMMITTED);
  });

  // Review round 2 of #67 (nit 2): the string's other parameters stay node-postgres' to read, as
  // connection parameters; they never become pool or client settings.
  it('keeps a string with options a string: its other parameters never become pool settings', () => {
    const { config, params } = sentBy(
      'postgresql://u:p@127.0.0.1:1/x?max=50&keepAlive=true&binary=true&options=-c%20work_mem%3D8MB',
    );
    const pool = config as Record<string, unknown>;
    expect([pool['max'], pool['keepAlive'], pool['binary']]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(typeof pool['connectionString']).toBe('string');
    expect(params).toMatchObject({
      host: '127.0.0.1',
      port: 1,
      database: 'x',
      user: 'u',
      options: `-c work_mem=8MB ${READ_COMMITTED}`,
    });
  });

  // Review round 2 of #67 (nit 3): node-postgres decodes the parameter names, so an encoded
  // `options` (or `+` for a space) is options too.
  it('an options parameter with an encoded name, or + for a space, keeps READ COMMITTED last', () => {
    expect(
      sentBy(
        'postgresql://u:p@127.0.0.1:1/x?op%74ions=-c%20default_transaction_isolation%3Dserializable',
      ).params.options,
    ).toBe(`-c default_transaction_isolation=serializable ${READ_COMMITTED}`);
    expect(sentBy('postgresql://u:p@127.0.0.1:1/x?options=-c+work_mem%3D8MB').params.options).toBe(
      `-c work_mem=8MB ${READ_COMMITTED}`,
    );
  });

  it('refuses a connection string with options that node-postgres cannot read', () => {
    expect(() => createPrismaClient('postgresql://u:p@[bad/x?options=-c%20a%3Db')).toThrow();
  });

  it('keeps PGOPTIONS (node-postgres reads it only without options) and adds READ COMMITTED after it', () => {
    configs.length = 0;
    const saved = process.env['PGOPTIONS'];
    process.env['PGOPTIONS'] = '-c work_mem=8MB';
    try {
      createPrismaClient('postgresql://u:p@127.0.0.1:1/x');
    } finally {
      if (saved === undefined) delete process.env['PGOPTIONS'];
      else process.env['PGOPTIONS'] = saved;
    }
    expect(configs).toEqual([
      {
        connectionString: 'postgresql://u:p@127.0.0.1:1/x',
        options: `-c work_mem=8MB ${READ_COMMITTED}`,
      },
    ]);
  });

  it('passes the connection timeout and keep-alive (with its first probe delay) when given', () => {
    configs.length = 0;
    createPrismaClient('postgresql://u:p@127.0.0.1:1/x', {
      connectionTimeoutMillis: 5000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 30_000,
    });
    expect(configs).toEqual([
      {
        connectionString: 'postgresql://u:p@127.0.0.1:1/x',
        connectionTimeoutMillis: 5000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 30_000,
        options: READ_COMMITTED,
      },
    ]);
  });

  it('passes statement_timeout to node-postgres', () => {
    configs.length = 0;
    createPrismaClient('postgresql://u:p@127.0.0.1:1/x', { statement_timeout: 5000 });
    expect(configs).toEqual([
      {
        connectionString: 'postgresql://u:p@127.0.0.1:1/x',
        statement_timeout: 5000,
        options: READ_COMMITTED,
      },
    ]);
  });

  it('the server takes READ COMMITTED as the connection default', async () => {
    const client = createPrismaClient(INGEST_URL);
    try {
      const [row] = await client.$queryRaw<{ level: string }[]>`
        SELECT current_setting('default_transaction_isolation') AS level`;
      expect(row!.level).toBe('read committed');
      const [source] = await client.$queryRaw<{ source: string }[]>`
        SELECT source FROM pg_settings WHERE name = 'default_transaction_isolation'`;
      expect(source!.source).toBe('client');
    } finally {
      await client.$disconnect();
    }
  });

  it("the server takes both a URL's own options and READ COMMITTED (review round 1 of #67, N3)", async () => {
    const url = new URL(INGEST_URL);
    url.searchParams.set('options', '-c work_mem=8MB');
    const client = createPrismaClient(url.toString());
    try {
      const [row] = await client.$queryRaw<{ work_mem: string; level: string }[]>`
        SELECT current_setting('work_mem') AS work_mem,
               current_setting('default_transaction_isolation') AS level`;
      expect(row).toEqual({ work_mem: '8MB', level: 'read committed' });
    } finally {
      await client.$disconnect();
    }
  });

  it('the server enforces statement_timeout: a longer query is cancelled (57014)', async () => {
    const client = createPrismaClient(INGEST_URL, { statement_timeout: 200 });
    try {
      const [row] = await client.$queryRaw<{ t: string }[]>`
        SELECT current_setting('statement_timeout') AS t`;
      expect(row!.t).toBe('200ms');
      await expect(client.$queryRaw`SELECT pg_sleep(1)`).rejects.toThrow(
        /57014|canceling statement/,
      );
    } finally {
      await client.$disconnect();
    }
  });

  describe('against a server that accepts and never answers', () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => sockets.add(socket));
    let port = 0;
    beforeAll(async () => {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as { port: number }).port;
    });
    afterAll(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    });

    it('a connection that never opens fails after connectionTimeoutMillis', async () => {
      const client = createPrismaClient(`postgresql://u:p@127.0.0.1:${port}/silent`, {
        connectionTimeoutMillis: 300,
      });
      const started = Date.now();
      try {
        await expect(client.$queryRaw`SELECT 1`).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(sockets.size).toBeGreaterThan(0);
      } finally {
        await client.$disconnect().catch(() => undefined);
      }
    });
  });
});
