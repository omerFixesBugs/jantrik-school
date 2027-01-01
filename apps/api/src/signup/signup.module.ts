import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TurnstileVerifier } from '../admission/public/turnstile.js';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformModule } from '../platform/platform.module.js';
import { SignupController } from './signup.controller.js';
import { SignupDecisionsController, SignupDecisionsService } from './signup-decisions.js';
import { SIGNUP_QUEUE, SignupNightlyProcessor, SignupNightlyService } from './signup-nightly.js';
import { SignupSteps } from './signup-steps.js';
import { SignupTokens } from './signup-tokens.js';
import { SignupService } from './signup.service.js';

/**
 * Self-serve sign-up, the server side (self-serve step 6a): the three public routes, the steps
 * and the nightly job. The platform's system functions (PlatformSystemService) are its only way
 * to signup_requests; InstituteProvisioning (global) makes the person and the institute; the
 * AuthModule signs the owner in. Step 6c adds the platform's requests page and its decisions
 * (SignupDecisionsController, a platform route: PlatformDb's transaction, the admin's definers),
 * here beside the steps an approval runs.
 */
@Module({
  imports: [AuthModule, PlatformModule, BullModule.registerQueue({ name: SIGNUP_QUEUE })],
  controllers: [SignupController, SignupDecisionsController],
  providers: [
    SignupService,
    SignupDecisionsService,
    SignupTokens,
    SignupSteps,
    SignupNightlyService,
    SignupNightlyProcessor,
    // Admission's verifier, its own instance here (no state; the fake in tests).
    TurnstileVerifier,
  ],
  exports: [SignupNightlyService],
})
export class SignupModule {}
