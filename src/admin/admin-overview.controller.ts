import { Body, Controller, Get, HttpCode, NotFoundException, Post } from '@nestjs/common';
import { IsBoolean, IsString, Length } from 'class-validator';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { DAY_MS } from '../common/time.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SiteService } from '../site/site.service.js';

class SafeguardingDto {
  @IsString() @Length(11, 11) publicId: string;
  @IsBoolean() value: boolean;
}

@Roles('ADMIN')
@Controller('admin')
export class AdminOverviewController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly site: SiteService,
  ) {}

  // What needs attention, where the on-call gaps are, and who has been serving.
  @Get('overview')
  async overview() {
    const since = new Date(Date.now() - 30 * DAY_MS);
    const [waiting, reports, officers, consultants, { timezone }] = await Promise.all([
      this.prisma.confession.count({ where: { status: 'AWAITING_ASSIGNMENT' } }),
      this.prisma.report.count({ where: { resolvedAt: null } }),
      this.prisma.user.findMany({ where: { isSafeguarding: true }, select: { publicId: true } }),
      this.prisma.consultant.findMany({
        where: { status: 'APPROVED' },
        select: {
          id: true, userId: true, displayName: true, shifts: true, onCall: true, replyHours: true,
          _count: {
            select: {
              assignments: { where: { status: 'ACTIVE' } },
              helpSessions: { where: { acceptedAt: { gt: since } } },
            },
          },
        },
      }),
      this.site.all(),
    ]);
    const sent = await this.prisma.message.groupBy({
      by: ['senderId'], where: { senderId: { in: consultants.map((c) => c.userId) }, createdAt: { gt: since } }, _count: true,
    });
    const coverage = Array.from({ length: 168 }, (_, hour) => consultants.filter((c) => c.shifts.includes(hour)).length);
    return {
      waiting,
      openReports: reports,
      safeguarding: officers.map((o) => o.publicId),
      timezone,
      coverage,
      onCallNow: consultants.filter((c) => c.onCall).length,
      activity: consultants.map((c) => ({
        id: c.id, displayName: c.displayName, replyHours: c.replyHours,
        activeCases: c._count.assignments, helpSessions: c._count.helpSessions,
        messages: sent.find((s) => s.senderId === c.userId)?._count ?? 0,
      })),
    };
  }

  @HttpCode(204)
  @Post('safeguarding')
  async safeguarding(@CurrentUser() admin: AuthUser, @Body() { publicId, value }: SafeguardingDto) {
    const user = await this.prisma.user.findUnique({ where: { publicId } });
    if (!user) throw new NotFoundException('No account has that ID');
    await this.prisma.user.update({ where: { id: user.id }, data: { isSafeguarding: value } });
    await this.prisma.auditLog.create({ data: { actorId: admin.id, action: value ? 'safeguarding.granted' : 'safeguarding.removed', targetId: user.id } });
  }
}
