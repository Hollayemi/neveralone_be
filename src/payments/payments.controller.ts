import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req, UnauthorizedException, type RawBodyRequest } from '@nestjs/common';
import { IsIn, IsInt, IsUUID, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { CurrentUser, Public, Roles, type AuthUser } from '../auth/decorators.js';
import { env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PaymentsService } from './payments.service.js';

class PayDto {
  @IsIn(['NGN', 'USD']) currency: string;
}
class VerifyDto {
  @IsUUID() reference: string;
}
class PriceDto extends PayDto {
  @IsInt() @Min(100) @Max(100_000_000) amount: number;
}

@Controller()
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly prisma: PrismaService,
  ) {}

  // The country header is set by a CDN such as Cloudflare. Without one, the payer chooses.
  @Get('payments/prices')
  async prices(@CurrentUser() u: AuthUser, @Req() req: Request) {
    const country = req.headers['cf-ipcountry'] ?? req.headers['x-vercel-ip-country'];
    const all = await this.payments.prices();
    if (u.role === 'ADMIN' || typeof country !== 'string') return all;
    return all.filter((p) => p.currency === (country === 'NG' ? 'NGN' : 'USD'));
  }

  @Post('confessions/:id/pay')
  pay(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() { currency }: PayDto) {
    return this.payments.start(u.id, id, currency);
  }

  @HttpCode(200)
  @Post('payments/verify')
  verify(@Body() { reference }: VerifyDto) {
    return this.payments.confirm(reference);
  }

  @Public()
  @HttpCode(200)
  @Post('payments/webhook')
  async webhook(@Req() req: RawBodyRequest<Request>) {
    const expected = createHmac('sha512', env.paystackKey).update(req.rawBody ?? '').digest();
    const given = Buffer.from(String(req.headers['x-paystack-signature'] ?? ''), 'hex');
    if (!env.paystackKey || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException();
    }
    const { event, data } = req.body as { event?: string; data?: { reference?: string } };
    if (event === 'charge.success' && data?.reference) await this.payments.confirm(data.reference);
    return { ok: true };
  }

  @Roles('ADMIN')
  @Put('admin/prices')
  async setPrice(@Body() { currency, amount }: PriceDto) {
    await this.prisma.price.update({ where: { currency }, data: { amount } });
    return { currency, amount };
  }
}
