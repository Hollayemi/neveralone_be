import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Length } from 'class-validator';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { CONTACT } from '../common/contact.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { RealtimeService } from '../common/realtime.service.js';
import { DAY_MS } from '../common/time.js';
import { ReportDto } from '../conversations/conversations.dto.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ensureAlias } from './alias.js';

class CommentDto {
  @IsString() @Length(1, 300) body: string;
}

const Id = () => Param('id', ParseUUIDPipe);
const CommentId = () => Param('commentId', ParseUUIDPipe);

@Controller('celebrations')
export class CelebrationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotifyService,
    private readonly realtime: RealtimeService,
  ) {}

  @Get()
  async list(@CurrentUser() u: AuthUser) {
    const rows = await this.prisma.celebration.findMany({
      where: { createdAt: { gt: new Date(Date.now() - 30 * DAY_MS) }, user: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        user: { select: { alias: true } }, cheers: { where: { userId: u.id } },
        _count: { select: { cheers: true, comments: { where: { user: { status: 'ACTIVE' } } } } },
      },
    });
    return rows.map((c) => ({
      id: c.id, days: c.days, alias: c.user.alias, createdAt: c.createdAt,
      mine: c.userId === u.id, cheered: c.cheers.length > 0, cheers: c._count.cheers, comments: c._count.comments,
    }));
  }

  @HttpCode(204)
  @Post(':id/cheer')
  async cheer(@CurrentUser() u: AuthUser, @Id() id: string) {
    const found = await this.find(id);
    const { count } = await this.prisma.cheer.createMany({ data: { celebrationId: id, userId: u.id }, skipDuplicates: true });
    if (count) this.changed(id);
    if (count && found.userId !== u.id) this.tell(found.userId);
  }

  @Get(':id/comments')
  async comments(@CurrentUser() u: AuthUser, @Id() id: string) {
    const found = await this.find(id);
    const rows = await this.prisma.celebrationComment.findMany({
      where: { celebrationId: id, user: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { user: { select: { alias: true } } },
    });
    return rows.reverse().map((c) => ({
      id: c.id, alias: c.user.alias, body: decrypt(c.body), createdAt: c.createdAt,
      mine: c.userId === u.id,
      // The person being celebrated, and administrators, may take a comment down.
      removable: c.userId === u.id || found.userId === u.id || u.role === 'ADMIN',
    }));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(204)
  @Post(':id/comments')
  async comment(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { body }: CommentDto) {
    const found = await this.find(id);
    const clean = body.trim();
    if (!clean) throw new BadRequestException('Write something first');
    if (CONTACT.test(clean)) throw new BadRequestException('For everyone’s safety, links, emails and phone numbers cannot be shared here');
    await ensureAlias(this.prisma, u.id);
    await this.prisma.celebrationComment.create({ data: { celebrationId: id, userId: u.id, body: encrypt(clean) } });
    this.changed(id);
    if (found.userId !== u.id) this.tell(found.userId);
  }

  @HttpCode(204)
  @Delete(':id/comments/:commentId')
  async remove(@CurrentUser() u: AuthUser, @Id() id: string, @CommentId() commentId: string) {
    const found = await this.find(id);
    const comment = await this.prisma.celebrationComment.findFirst({ where: { id: commentId, celebrationId: id } });
    if (!comment) throw new NotFoundException();
    if (comment.userId !== u.id && found.userId !== u.id && u.role !== 'ADMIN') throw new ForbiddenException();
    // Kept when it has been reported, so removing it cannot destroy the evidence.
    if (await this.prisma.report.findFirst({ where: { commentId, resolvedAt: null } })) {
      throw new BadRequestException('This comment has been reported and is waiting for review');
    }
    await this.prisma.celebrationComment.delete({ where: { id: commentId } });
    this.changed(id);
  }

  @HttpCode(204)
  @Post(':id/comments/:commentId/report')
  async report(@CurrentUser() u: AuthUser, @Id() id: string, @CommentId() commentId: string, @Body() { reason }: ReportDto) {
    if (!(await this.prisma.celebrationComment.findFirst({ where: { id: commentId, celebrationId: id } }))) throw new NotFoundException();
    await this.prisma.report.create({ data: { reporterId: u.id, commentId, reason: encrypt(reason) } });
    await this.notify.admins({ category: 'urgent', title: 'A safety report needs review', url: '/admin/safety' }, true);
  }

  private async find(id: string) {
    const found = await this.prisma.celebration.findUnique({ where: { id } });
    if (!found) throw new NotFoundException();
    return found;
  }

  private changed(id: string) {
    this.realtime.emit(null, 'celebration:changed', { id });
  }

  private tell(userId: string) {
    void this.notify.send([userId], { category: 'community', title: 'People are celebrating with you', url: '/me/community?view=celebrations' });
  }
}
