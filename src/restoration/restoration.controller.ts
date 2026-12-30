import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { addDays, local } from '../common/time.js';
import { CheckInResponse } from '../generated/prisma/client.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

class PlanDto {
  @IsUUID() confessionId: string;
  @IsString() @Length(5, 500) goal: string;
  @IsInt() @Min(1) @Max(30) everyDays: number;
}
class PlanPatchDto {
  @IsBoolean() active: boolean;
}
class CheckInDto {
  @IsIn(Object.values(CheckInResponse)) response: CheckInResponse;
  @IsOptional() @IsString() @Length(1, 1000) note?: string;
}
class ReflectionDto {
  @IsString() @MaxLength(1000) hard: string;
  @IsString() @MaxLength(1000) helped: string;
  @IsString() @MaxLength(500) goal: string;
}

const ALERTING: CheckInResponse[] = ['TEMPTED', 'SETBACK', 'WANT_TO_TALK'];

@Controller()
export class RestorationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotifyService,
  ) {}

  @Post('restoration-plans')
  async create(@CurrentUser() u: AuthUser, @Body() { confessionId, goal, everyDays }: PlanDto) {
    const owned = await this.prisma.confession.findFirst({ where: { id: confessionId, userId: u.id } });
    if (!owned) throw new NotFoundException();
    return this.prisma.plan.create({ data: { confessionId, everyDays, goal: encrypt(goal) }, select: { id: true } });
  }

  @Get('restoration-plans/me')
  async mine(@CurrentUser() u: AuthUser) {
    const plans = await this.prisma.plan.findMany({
      where: { confession: { userId: u.id } },
      orderBy: { createdAt: 'desc' },
      include: { checkIns: { orderBy: { createdAt: 'desc' }, take: 10 } },
    });
    return plans.map((p) => ({
      id: p.id, goal: decrypt(p.goal), everyDays: p.everyDays, active: p.active,
      checkIns: p.checkIns.map((c) => ({ response: c.response, note: c.note && decrypt(c.note), createdAt: c.createdAt })),
    }));
  }

  // Pause or resume. A paused plan sends no reminders.
  @HttpCode(204)
  @Patch('restoration-plans/:id')
  async pause(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() { active }: PlanPatchDto) {
    const { count } = await this.prisma.plan.updateMany({ where: { id, confession: { userId: u.id } }, data: { active } });
    if (!count) throw new NotFoundException();
  }

  @Post('restoration-plans/:id/check-ins')
  async checkIn(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) planId: string, @Body() { response, note }: CheckInDto) {
    const plan = await this.prisma.plan.findFirst({ where: { id: planId, active: true, confession: { userId: u.id } } });
    if (!plan) throw new NotFoundException();
    const { id } = await this.prisma.checkIn.create({ data: { planId, response, note: note ? encrypt(note) : null }, select: { id: true } });

    let consultantTold = false;
    if (ALERTING.includes(response)) {
      const active = await this.prisma.assignment.findFirst({
        where: { confessionId: plan.confessionId, status: 'ACTIVE' }, select: { consultant: { select: { userId: true } } },
      });
      if (active) {
        consultantTold = true;
        await this.notify.send([active.consultant.userId], { category: 'urgent', title: 'Someone you support could use a word', url: '/me/home' });
      }
    }
    return { id, consultantTold };
  }

  @Get('reflections')
  async reflections(@CurrentUser() u: AuthUser) {
    const rows = await this.prisma.reflection.findMany({ where: { userId: u.id }, orderBy: { weekStart: 'desc' }, take: 8 });
    return {
      weekStart: await this.week(u.id),
      items: rows.map((r) => ({ weekStart: r.weekStart, hard: decrypt(r.hard), helped: decrypt(r.helped), goal: decrypt(r.goal) })),
    };
  }

  @HttpCode(204)
  @Put('reflections')
  async reflect(@CurrentUser() u: AuthUser, @Body() { hard, helped, goal }: ReflectionDto) {
    const weekStart = await this.week(u.id);
    const data = { hard: encrypt(hard), helped: encrypt(helped), goal: encrypt(goal) };
    await this.prisma.reflection.upsert({
      where: { userId_weekStart: { userId: u.id, weekStart } }, create: { userId: u.id, weekStart, ...data }, update: data,
    });
  }

  // Monday of the current week where the user is.
  private async week(userId: string) {
    const { timezone } = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } });
    const { day, weekHour } = local(timezone);
    return addDays(day, -Math.floor(weekHour / 24));
  }
}
