import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { ensureAlias } from '../community/alias.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { RealtimeService } from '../common/realtime.service.js';
import { addDays, local } from '../common/time.js';
import { DayStatus, Prisma } from '../generated/prisma/client.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { stats } from './streaks.js';

// How far back a day can still be filled in, so a long streak cannot be typed in all at once.
const BACKFILL_DAYS = 7;

class JourneyDto {
  @IsString() @Length(2, 60) title: string;
  @IsOptional() @IsBoolean() shareWithConsultant?: boolean;
}
class JourneyPatchDto {
  @IsOptional() @IsString() @Length(2, 60) title?: string;
  @IsOptional() @IsBoolean() shareWithConsultant?: boolean;
}
class DayDto {
  @IsIn(Object.values(DayStatus)) status: DayStatus;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
class MonthQuery {
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
}

const Id = () => Param('id', ParseUUIDPipe);

// A private calendar, kept separately from any confession.
@Controller('journeys')
export class JourneysController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotifyService,
    private readonly realtime: RealtimeService,
  ) {}

  @Get()
  async list(@CurrentUser() u: AuthUser) {
    const today = await this.today(u.id);
    const journeys = await this.prisma.journey.findMany({
      where: { userId: u.id }, orderBy: { createdAt: 'asc' },
      include: { days: { select: { day: true, status: true } } },
    });
    const shared = await this.prisma.celebration.findMany({ where: { userId: u.id }, select: { streakKey: true, days: true } });
    return journeys.map((j) => {
      const s = stats(j.days, today);
      return {
        id: j.id,
        title: decrypt(j.title),
        shareWithConsultant: j.shareWithConsultant,
        today,
        earliest: addDays(today, -BACKFILL_DAYS),
        todayStatus: j.days.find((d) => d.day === today)?.status ?? null,
        ...s,
        shared: shared.some((c) => c.streakKey === `${j.id}:${s.since}` && c.days === s.milestone),
      };
    });
  }

  @Post()
  async create(@CurrentUser() u: AuthUser, @Body() { title, shareWithConsultant }: JourneyDto) {
    if ((await this.prisma.journey.count({ where: { userId: u.id } })) >= 5) throw new BadRequestException('You can keep up to five calendars');
    return this.prisma.journey.create({ data: { userId: u.id, title: encrypt(title.trim()), shareWithConsultant }, select: { id: true } });
  }

  @HttpCode(204)
  @Patch(':id')
  async update(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { title, shareWithConsultant }: JourneyPatchDto) {
    await this.own(u.id, id);
    await this.prisma.journey.update({ where: { id }, data: { title: title ? encrypt(title.trim()) : undefined, shareWithConsultant } });
  }

  @HttpCode(204)
  @Delete(':id')
  async remove(@CurrentUser() u: AuthUser, @Id() id: string) {
    await this.own(u.id, id);
    await this.prisma.journey.delete({ where: { id } });
  }

  @Get(':id/days')
  async month(@CurrentUser() u: AuthUser, @Id() id: string, @Query() { month }: MonthQuery) {
    await this.own(u.id, id);
    const prefix = month ?? (await this.today(u.id)).slice(0, 7);
    const rows = await this.prisma.journeyDay.findMany({ where: { journeyId: id, day: { startsWith: prefix } }, orderBy: { day: 'asc' } });
    return rows.map((d) => ({ day: d.day, status: d.status, note: d.note && decrypt(d.note) }));
  }

  @Put(':id/days/:day')
  async mark(@CurrentUser() u: AuthUser, @Id() id: string, @Param('day') day: string, @Body() { status, note }: DayDto) {
    const journey = await this.own(u.id, id);
    const today = await this.today(u.id);
    this.editable(day, today);
    const before = await this.prisma.journeyDay.findUnique({ where: { journeyId_day: { journeyId: id, day } } });
    const data = { status, note: note === undefined ? undefined : note.trim() ? encrypt(note.trim()) : null };
    await this.prisma.journeyDay.upsert({ where: { journeyId_day: { journeyId: id, day } }, create: { journeyId: id, day, ...data }, update: data });

    if (status === 'RELAPSED' && before?.status !== 'RELAPSED' && journey.shareWithConsultant) await this.tellConsultants(u.id);
    const s = stats(await this.prisma.journeyDay.findMany({ where: { journeyId: id }, select: { day: true, status: true } }), today);
    return s;
  }

  @HttpCode(204)
  @Delete(':id/days/:day')
  async clear(@CurrentUser() u: AuthUser, @Id() id: string, @Param('day') day: string) {
    await this.own(u.id, id);
    this.editable(day, await this.today(u.id));
    await this.prisma.journeyDay.deleteMany({ where: { journeyId: id, day } });
  }

  // Shares a milestone with everyone, under the community name only. Never the title or what it is about.
  @Post(':id/celebrate')
  async celebrate(@CurrentUser() u: AuthUser, @Id() id: string) {
    await this.own(u.id, id);
    const days = await this.prisma.journeyDay.findMany({ where: { journeyId: id }, select: { day: true, status: true } });
    const { milestone, since } = stats(days, await this.today(u.id));
    if (!milestone) throw new BadRequestException('There is no milestone to celebrate yet');
    const alias = await ensureAlias(this.prisma, u.id);
    try {
      const saved = await this.prisma.celebration.create({ data: { userId: u.id, days: milestone, streakKey: `${id}:${since}` } });
      this.realtime.emit(null, 'celebration', { id: saved.id, alias, days: milestone });
      return { id: saved.id, alias, days: milestone };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('Already shared');
      throw error;
    }
  }

  private async own(userId: string, id: string) {
    const found = await this.prisma.journey.findFirst({ where: { id, userId } });
    if (!found) throw new NotFoundException();
    return found;
  }

  private async today(userId: string) {
    const { timezone } = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } });
    return local(timezone).day;
  }

  private editable(day: string, today: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || addDays(day, 0) !== day) throw new BadRequestException('Not a date');
    if (day > today) throw new BadRequestException('That day has not happened yet');
    if (day < addDays(today, -BACKFILL_DAYS)) throw new BadRequestException(`Only the last ${BACKFILL_DAYS} days can be changed`);
  }

  private async tellConsultants(userId: string) {
    const active = await this.prisma.assignment.findMany({
      where: { status: 'ACTIVE', confession: { userId } }, select: { consultant: { select: { userId: true } } },
    });
    await this.notify.send(active.map((a) => a.consultant.userId), { category: 'urgent', title: 'Someone you support could use a word', url: '/me/home' });
  }
}
