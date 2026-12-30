import { Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotifyService } from '../notify/notify.service.js';
import { DAY_MS } from '../common/time.js';

@Controller('celebrations')
export class CelebrationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotifyService,
  ) {}

  @Get()
  async list(@CurrentUser() u: AuthUser) {
    const rows = await this.prisma.celebration.findMany({
      where: { createdAt: { gt: new Date(Date.now() - 30 * DAY_MS) }, user: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: { select: { alias: true } }, cheers: { where: { userId: u.id } }, _count: { select: { cheers: true } } },
    });
    return rows.map((c) => ({
      id: c.id, days: c.days, alias: c.user.alias, createdAt: c.createdAt,
      mine: c.userId === u.id, cheered: c.cheers.length > 0, cheers: c._count.cheers,
    }));
  }

  @HttpCode(204)
  @Post(':id/cheer')
  async cheer(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const found = await this.prisma.celebration.findUnique({ where: { id } });
    if (!found) throw new NotFoundException();
    const { count } = await this.prisma.cheer.createMany({ data: { celebrationId: id, userId: u.id }, skipDuplicates: true });
    if (count && found.userId !== u.id) void this.notify.send([found.userId], { category: 'community', title: 'People are celebrating with you', url: '/me/community' });
  }
}
