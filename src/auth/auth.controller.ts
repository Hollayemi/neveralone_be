import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AuthService } from './auth.service.js';
import { AllowUnconfirmed, CurrentUser, Public, type AuthUser } from './decorators.js';
import { ChangePasswordDto, LoginDto, RecoverDto, RegisterDto } from './dto/auth.dto.js';
import { OriginGuard } from './guards/origin.guard.js';

const COOKIE = 'na_refresh';
const cookie: CookieOptions = { httpOnly: true, secure: env.isProduction, sameSite: 'strict', path: '/api/v1/auth' };
const strict = { default: { limit: 5, ttl: 60_000 } };

type Session = Awaited<ReturnType<AuthService['login']>>;

@Controller('auth')
@UseGuards(OriginGuard)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle(strict)
  @Post('register')
  async register(@Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const { recoveryCode, ...session } = await this.auth.register(dto);
    return { ...this.setCookie(res, session), recoveryCode };
  }

  @Public()
  @Throttle(strict)
  @HttpCode(200)
  @Post('login')
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    return this.setCookie(res, await this.auth.login(dto));
  }

  @Public()
  @HttpCode(200)
  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.setCookie(res, await this.auth.refresh(req.cookies?.[COOKIE]));
  }

  @Public()
  @Throttle(strict)
  @HttpCode(200)
  @Post('recover')
  recover(@Body() dto: RecoverDto) {
    return this.auth.recover(dto);
  }

  @AllowUnconfirmed()
  @HttpCode(204)
  @Post('logout')
  async logout(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(user.sessionId);
    res.clearCookie(COOKIE, cookie);
  }

  @AllowUnconfirmed()
  @HttpCode(204)
  @Post('logout-all')
  async logoutAll(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.auth.logoutAll(user.id);
    res.clearCookie(COOKIE, cookie);
  }

  @Throttle(strict)
  @HttpCode(204)
  @Post('change-password')
  async changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto, @Res({ passthrough: true }) res: Response) {
    await this.auth.changePassword(user.id, dto);
    res.clearCookie(COOKIE, cookie);
  }

  @AllowUnconfirmed()
  @Get('me')
  me(@CurrentUser() { publicId, role, safeguarding, confirmed }: AuthUser) {
    return { publicId, role, safeguarding, needsConsent: !confirmed };
  }

  private setCookie(res: Response, { refreshToken, expiresAt, ...body }: Session) {
    res.cookie(COOKIE, refreshToken, { ...cookie, expires: expiresAt });
    res.setHeader('Cache-Control', 'no-store');
    return body;
  }
}
