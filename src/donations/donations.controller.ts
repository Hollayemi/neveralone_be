import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { Public, Roles } from '../auth/decorators.js';
import { DonationsService } from './donations.service.js';

class DonateDto {
  @IsIn(['NGN', 'USD']) currency: string;
  @IsInt() @Min(100) @Max(1_000_000_000) amount: number;
  @IsOptional() @IsEmail() email?: string;
}
class VerifyDto {
  @IsUUID() reference: string;
}

@Controller()
export class DonationsController {
  constructor(private readonly donations: DonationsService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('donations')
  give(@Body() { currency, amount, email }: DonateDto) {
    return this.donations.start(currency, amount, email);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('donations/verify')
  verify(@Body() { reference }: VerifyDto) {
    return this.donations.confirm(reference);
  }

  @Roles('ADMIN')
  @Get('admin/donations')
  summary() {
    return this.donations.summary();
  }
}
