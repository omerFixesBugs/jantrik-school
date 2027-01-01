import { SIGNUP_TERMS_VERSION, type SignupOptions } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { Clock } from '../common/clock.js';
import { SignupService } from './signup.service.js';

// GET /public/signup/options with no settings row (self-serve step 6b, review round 1, A4; round
// 2, N6): the platform's functions answer NULL, and the route fails closed. Unit-tested with the
// readers faked, so no test deletes the shared settings row (the e2e covers the rest).

type Args = ConstructorParameters<typeof SignupService>;

function service(mode: string | null, offer: unknown, published = true): SignupService {
  const limiter = { consume: () => Promise.resolve() };
  const system = {
    signupMode: () => Promise.resolve(mode ?? 'CLOSED'),
    billingOffer: () => Promise.resolve(offer),
  };
  const prisma = {
    client: {
      instituteType: {
        findMany: () => Promise.resolve([{ key: 'COACHING', nameBn: 'কোচিং', nameEn: 'Coaching' }]),
      },
    },
  };
  const none = {} as never;
  return new SignupService(
    none as Args[0],
    none as Args[1],
    none as Args[2],
    limiter as unknown as Args[3],
    system as unknown as Args[4],
    none as Args[5],
    none as Args[6],
    prisma as unknown as Args[7],
    none as Args[8],
    new Clock(),
    { published: () => published } as unknown as Args[10],
  );
}

describe('the options with no settings row', () => {
  it('closed, nothing priced, the types and the Terms still there', async () => {
    const body: SignupOptions = await service(null, null).options('203.0.113.9');
    expect(body.open).toBe(false);
    expect(body.prices).toMatchObject({ minimumPaisa: 0, packages: [], onSale: false });
    expect(Object.values(body.prices.modulePrices).every((v) => v === 0)).toBe(true);
    expect(body.types.map((t) => t.key)).toEqual(['COACHING']);
    expect(body.termsVersion).toBe(SIGNUP_TERMS_VERSION);
  });

  it('closed even when a mode says open but the offer is gone (fails closed)', async () => {
    expect((await service('OPEN', null).options('203.0.113.9')).open).toBe(false);
  });
});

describe('the options and the Terms (self-serve step 6c, SS-6c.12)', () => {
  const offer = {
    models: 'MODULES',
    minimumPaisa: 0,
    modulePrices: {},
    packages: [],
    onSale: false,
  };

  it('closed while the Terms are not published, whatever the mode', async () => {
    for (const mode of ['OPEN', 'APPROVAL', 'CLOSED']) {
      expect((await service(mode, offer, false).options('203.0.113.9')).open, mode).toBe(false);
    }
  });

  it('the mode decides once they are published', async () => {
    expect((await service('OPEN', offer).options('203.0.113.9')).open).toBe(true);
    expect((await service('APPROVAL', offer).options('203.0.113.9')).open).toBe(true);
    expect((await service('CLOSED', offer).options('203.0.113.9')).open).toBe(false);
  });
});
