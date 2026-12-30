import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Patch, Post, Res, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import argon2 from 'argon2';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Matches, Max, Min, ValidateIf } from 'class-validator';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { consented, underAge } from '../auth/auth.service.js';
import { AllowUnconfirmed, CurrentUser, type AuthUser } from '../auth/decorators.js';
import { ConfirmDto } from '../auth/dto/auth.dto.js';
import { ensureAlias } from '../community/alias.js';
import { age, isTimeZone } from '../common/time.js';
import { ConfessionsService } from '../confessions/confessions.service.js';
import { endConsultantWork } from '../consultants/end-work.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

class AccountDto {
  @IsOptional() @IsString() @Length(1, 64) timezone?: string;
  // Null switches the daily reminder off.
  @ValidateIf((o) => o.reminderHour !== undefined && o.reminderHour !== null) @IsInt() @Min(0) @Max(23) reminderHour?: number | null;
  @IsOptional() @IsBoolean() notifyMessages?: boolean;
  @IsOptional() @IsBoolean() notifyReminders?: boolean;
  @IsOptional() @IsBoolean() notifyCommunity?: boolean;
  @IsOptional() @Matches(/^(?!.*\d{4})[A-Za-z][A-Za-z0-9 ]{2,29}$/, { message: 'Use 3 to 30 letters, numbers or spaces, starting with a letter' }) alias?: string;
}
class DeleteDto {
  @IsString() @Length(1, 128) password: string;
}

@Controller('account')
export class AccountController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly confessions: ConfessionsService,
  ) {}

  // For accounts made before the age check, and consultant accounts made by an admin.
  @AllowUnconfirmed()
  @HttpCode(204)
  @Post('confirm')
  async confirm(@CurrentUser() u: AuthUser, @Body() { birthDate }: ConfirmDto) {
    if (!(age(birthDate) >= 18)) {
      // Suspended, so a second guess at a birth date does not work.
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: u.id }, data: { status: 'SUSPENDED' } });
        await tx.session.deleteMany({ where: { userId: u.id } });
      });
      throw underAge();
    }
    await this.prisma.user.update({ where: { id: u.id }, data: consented() });
  }

  @Get()
  async read(@CurrentUser() u: AuthUser) {
    const alias = await ensureAlias(this.prisma, u.id);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: u.id },
      select: { publicId: true, timezone: true, reminderHour: true, notifyMessages: true, notifyReminders: true, notifyCommunity: true },
    });
    return { ...user, alias };
  }

  @Patch()
  async update(@CurrentUser() u: AuthUser, @Body() dto: AccountDto) {
    if (dto.timezone && !isTimeZone(dto.timezone)) throw new BadRequestException('Unknown time zone');
    if (dto.alias && /^hope/i.test(dto.alias)) throw new BadRequestException('Choose a different community name');
    try {
      await this.prisma.user.update({ where: { id: u.id }, data: dto });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('That community name is taken');
      throw error;
    }
    return this.read(u);
  }

  @AllowUnconfirmed()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(204)
  @Post('delete')
  async remove(@CurrentUser() u: AuthUser, @Body() { password }: DeleteDto, @Res({ passthrough: true }) res: Response) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: u.id }, include: { consultant: true } });
    if (!(await argon2.verify(user.passwordHash, password))) throw new UnauthorizedException('That password is not right');
    if (user.role === 'ADMIN' && (await this.prisma.user.count({ where: { role: 'ADMIN', status: 'ACTIVE' } })) < 2) {
      throw new ConflictException('Make another administrator before deleting the only one');
    }
    if (!user.consultant) {
      // Everything personal goes with the account. Payment records stay, no longer linked to anyone.
      await this.prisma.user.delete({ where: { id: u.id } });
    } else {
      // A consultant's replies belong to other people's conversations, so the profile is emptied instead.
      const consultantId = user.consultant.id;
      await this.prisma.$transaction(async (tx) => {
        await endConsultantWork(tx, consultantId);
        await tx.consultant.update({
          where: { id: consultantId },
          data: { displayName: 'Former consultant', bio: '', expertise: [], languages: [], notifyEmail: null, notifyPhone: null },
        });
        const owned = { where: { userId: u.id } };
        await tx.confession.deleteMany(owned);
        await tx.journey.deleteMany(owned);
        await tx.reflection.deleteMany(owned);
        await tx.testimony.deleteMany(owned);
        await tx.celebration.deleteMany(owned);
        await tx.celebrationComment.deleteMany(owned);
        await tx.helpRequest.deleteMany(owned);
        await tx.groupMember.deleteMany(owned);
        await tx.groupMessage.deleteMany({ where: { senderId: u.id } });
        await tx.pushSubscription.deleteMany(owned);
        await tx.notification.deleteMany(owned);
        await tx.session.deleteMany(owned);
        await tx.user.update({
          where: { id: u.id },
          data: {
            status: 'SUSPENDED', loginName: null, alias: null, isSafeguarding: false,
            passwordHash: await argon2.hash(randomBytes(32)), recoveryHash: randomBytes(32).toString('hex'),
          },
        });
      });
      await this.confessions.matchWaiting();
    }
    res.clearCookie('na_refresh', { path: '/api/v1/auth' });
  }
}
