import { Body, ConflictException, Controller, Get, Patch, Post } from '@nestjs/common';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { ConfessionsService } from '../confessions/confessions.service.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ApplicationDto, AvailabilityDto, ConsultantSettingsDto } from './consultants.dto.js';

const profile = { id: true, displayName: true, bio: true, expertise: true, languages: true, available: true, replyHours: true };

@Controller()
export class ConsultantsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly confessions: ConfessionsService,
    private readonly notify: NotifyService,
  ) {}

  @Get('consultants')
  list() {
    return this.prisma.consultant.findMany({ where: { status: 'APPROVED' }, select: profile });
  }

  @Post('consultants/applications')
  async apply(@CurrentUser() user: AuthUser, @Body() { acceptConduct: _, ...dto }: ApplicationDto) {
    if (await this.prisma.consultant.findUnique({ where: { userId: user.id } })) {
      throw new ConflictException('You have already applied');
    }
    const saved = await this.prisma.consultant.create({
      data: { ...dto, userId: user.id, conductAcceptedAt: new Date() },
      select: { id: true, status: true },
    });
    void this.notify.admins({ category: 'community', title: 'A consultant application is waiting', url: '/admin' });
    return saved;
  }

  @Get('consultants/applications/me')
  async application(@CurrentUser() user: AuthUser) {
    const found = await this.prisma.consultant.findUnique({ where: { userId: user.id }, select: { status: true } });
    return { status: found?.status ?? null };
  }

  @Roles('CONSULTANT')
  @Get('consultant/me')
  async me(@CurrentUser() user: AuthUser) {
    const c = await this.prisma.consultant.findUniqueOrThrow({
      where: { userId: user.id },
      include: { _count: { select: { assignments: { where: { status: 'ACTIVE' } }, helpSessions: true } } },
    });
    return {
      displayName: c.displayName, available: c.available, onCall: c.onCall, replyHours: c.replyHours, shifts: c.shifts,
      conductAccepted: !!c.conductAcceptedAt,
      notifyEmail: c.notifyEmail ? decrypt(c.notifyEmail) : '',
      notifyPhone: c.notifyPhone ? decrypt(c.notifyPhone) : '',
      emailAlerts: c.emailAlerts, smsAlerts: c.smsAlerts,
      activeCases: c._count.assignments, helpSessions: c._count.helpSessions,
    };
  }

  @Roles('CONSULTANT')
  @Patch('consultant/me')
  async settings(@CurrentUser() user: AuthUser, @Body() { acceptConduct, notifyEmail, notifyPhone, ...dto }: ConsultantSettingsDto) {
    const sealed = (v: string | undefined) => (v === undefined ? undefined : v ? encrypt(v) : null);
    await this.prisma.consultant.update({
      where: { userId: user.id },
      data: { ...dto, notifyEmail: sealed(notifyEmail), notifyPhone: sealed(notifyPhone), ...(acceptConduct && { conductAcceptedAt: new Date(), available: dto.available ?? true }) },
    });
    // Someone may be waiting for exactly this.
    if (dto.available || acceptConduct) await this.confessions.matchWaiting();
    return this.me(user);
  }

  @Roles('CONSULTANT')
  @Patch('consultant/me/availability')
  async availability(@CurrentUser() user: AuthUser, @Body() { available }: AvailabilityDto) {
    await this.prisma.consultant.update({ where: { userId: user.id }, data: { available } });
    if (available) await this.confessions.matchWaiting();
    return { available };
  }
}
