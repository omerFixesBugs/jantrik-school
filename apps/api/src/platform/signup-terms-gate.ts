import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SIGNUP_TERMS_PUBLISHED } from '@jantrik/shared';
import type { Env } from '../config/env.js';

/**
 * Whether the approved Terms are published (self-serve step 6c, SS-6c.2): SIGNUP_TERMS_PUBLISHED,
 * which the owner sets true in the PR that puts them on /terms. Until then an admin may only keep
 * sign-up CLOSED. Tests only: JANTRIK_TEST_TERMS_PUBLISHED (NODE_ENV=test, env.ts refuses it
 * otherwise); the API's own tests turn this provider both ways.
 */
@Injectable()
export class SignupTermsGate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  published(): boolean {
    return (
      SIGNUP_TERMS_PUBLISHED || this.config.get('JANTRIK_TEST_TERMS_PUBLISHED', { infer: true })
    );
  }
}
