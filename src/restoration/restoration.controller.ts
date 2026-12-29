import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { CheckInResponse } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

class PlanDto {
  @IsUUID() confessionId: string;
  @IsString() @Length(5, 500) goal: string;
  @IsInt() @Min(1) @Max(30) everyDays: number;
}
class CheckInDto {
  @IsIn(Object.values(CheckInResponse)) response: CheckInResponse;
  @IsOptional() @IsString() @Length(1, 1000) note?: string;
}

@Controller('restoration-plans')
export class RestorationController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  async create(@CurrentUser() u: AuthUser, @Body() { confessionId, goal, everyDays }: PlanDto) {
    const owned = await this.prisma.confession.findFirst({ where: { id: confessionId, userId: u.id } });
    if (!owned) throw new NotFoundException();
    return this.prisma.plan.create({ data: { confessionId, everyDays, goal: encrypt(goal) }, select: { id: true } });
  }

  @Get('me')
  async mine(@CurrentUser() u: AuthUser) {
    const plans = await this.prisma.plan.findMany({
      where: { confession: { userId: u.id } },
      include: { checkIns: { orderBy: { createdAt: 'desc' }, take: 10 } },
    });
    return plans.map((p) => ({
      id: p.id, goal: decrypt(p.goal), everyDays: p.everyDays, active: p.active,
      checkIns: p.checkIns.map((c) => ({ response: c.response, note: c.note && decrypt(c.note), createdAt: c.createdAt })),
    }));
  }

  @Post(':id/check-ins')
  async checkIn(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) planId: string, @Body() { response, note }: CheckInDto) {
    const plan = await this.prisma.plan.findFirst({ where: { id: planId, active: true, confession: { userId: u.id } } });
    if (!plan) throw new NotFoundException();
    return this.prisma.checkIn.create({ data: { planId, response, note: note ? encrypt(note) : null }, select: { id: true } });
  }
}
