import { Body, Controller, Get, Header, Headers, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SIGNUP_NEXT_PATH,
  SIGNUP_SIGN_IN_PATH,
  SIGNUP_TOKEN_HEADER,
  type SignupOptions,
  type SignupSubmitResponse,
  type SignupVerifyResponse,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { deliverAuth, sessionMeta } from '../auth/auth-delivery.js';
import { Public } from '../common/decorators.js';
import type { Env } from '../config/env.js';
import { SignupService } from './signup.service.js';

/**
 * Self-serve sign-up (self-serve step 6a): no login. The phone is proven by a sign-up code, then
 * carried in `X-Signup-Token` (30 minutes). JSON only and refused from other sites (app.setup.ts).
 */
@Controller('public/signup')
@Public()
export class SignupController {
  constructor(
    private readonly signup: SignupService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * The form's choices (self-serve step 6b, SS-6b.1): nothing private, so a browser may keep an
   * answer a minute (a mode or a price changed meanwhile is the submit's to answer). A refusal (the
   * address's limit, an error) is never kept (review round 1, A1).
   */
  @Get('options')
  async options(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SignupOptions> {
    res.setHeader('Cache-Control', 'no-store');
    const options = await this.signup.options(req.ip ?? 'unknown');
    res.setHeader('Cache-Control', 'public, max-age=60');
    return options;
  }

  @Post('otp')
  @Header('Cache-Control', 'no-store')
  @HttpCode(202)
  otp(@Body() body: unknown, @Req() req: Request): Promise<{ expiresIn: number }> {
    return this.signup.requestOtp(body, req.ip ?? 'unknown');
  }

  @Post('otp/verify')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  verify(@Body() body: unknown, @Req() req: Request): Promise<SignupVerifyResponse> {
    return this.signup.verifyOtp(body, req.ip ?? 'unknown');
  }

  /**
   * 201 CREATED: the institute made and its owner signed in (the refresh cookie on the web), with
   * where to go; 201 CREATED_SIGN_IN: made for a person who had an account, nobody signed in (no
   * cookie), the sign-in page next (review round 1, A3); 202: the request waits for a platform
   * admin.
   */
  @Post('submit')
  @Header('Cache-Control', 'no-store')
  async submit(
    @Headers(SIGNUP_TOKEN_HEADER) token: string | undefined,
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SignupSubmitResponse> {
    const done = await this.signup.submit(token, body, req.ip ?? 'unknown', sessionMeta(req));
    res.status(done.status);
    if (done.status === 202) return done.body;
    if ('signIn' in done) {
      return { outcome: 'CREATED_SIGN_IN', next: SIGNUP_SIGN_IN_PATH, tenant: { slug: done.slug } };
    }
    return {
      outcome: 'CREATED',
      next: SIGNUP_NEXT_PATH,
      ...deliverAuth(this.config, done.auth, done.client, res),
    };
  }
}
