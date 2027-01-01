import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import type { Env } from '../config/env.js';
import { ExitsModule } from '../exits/exits.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { LoginPrismaService } from './login-prisma.service.js';
import { OtpService } from './otp.service.js';
import { PasswordController } from './password.controller.js';
import { PasswordSettingsService } from './password-settings.service.js';
import { PasswordService } from './password.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

@Module({
  imports: [
    ExitsModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
      }),
    }),
  ],
  controllers: [AuthController, PasswordController],
  providers: [
    AuthService,
    LoginPrismaService,
    OtpService,
    PasswordService,
    PasswordSettingsService,
    SessionService,
    TokenService,
  ],
  // OtpService: the sign-up's code (self-serve step 6a, src/signup).
  exports: [TokenService, SessionService, PasswordService, AuthService, OtpService],
})
export class AuthModule {}
