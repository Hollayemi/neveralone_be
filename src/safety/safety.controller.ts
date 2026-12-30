import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { IsIn, IsString, Length } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { openVoice } from '../common/voice.js';
import { ConfessionsService } from '../confessions/confessions.service.js';
import { endConsultantWork } from '../consultants/end-work.js';
import type { Report } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

class ResolveDto {
  @IsString() @Length(3, 1000) resolution: string;
  @IsIn(['NONE', 'REMOVE_FROM_GROUP', 'SUSPEND']) action: 'NONE' | 'REMOVE_FROM_GROUP' | 'SUSPEND';
}

const Id = () => Param('id', ParseUUIDPipe);

function allowed(user: AuthUser) {
  if (user.role !== 'ADMIN' && !user.safeguarding) throw new ForbiddenException();
}

// Reports from conversations, groups and urgent help. Only a safeguarding officer may read what was said.
@Controller('safety/reports')
export class SafetyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly confessions: ConfessionsService,
  ) {}

  @Get()
  async list(@CurrentUser() u: AuthUser) {
    allowed(u);
    const reports = await this.prisma.report.findMany({ orderBy: [{ resolvedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }], take: 100 });
    return Promise.all(
      reports.map(async (r) => {
        const { reporter, reported } = await this.parties(r);
        return {
          id: r.id,
          kind: r.assignmentId ? 'conversation' : r.groupMessageId ? 'group' : r.commentId ? 'comment' : 'help',
          reason: decrypt(r.reason),
          reporter,
          reported: reported && { publicId: reported.publicId, consultant: reported.consultant?.displayName ?? null },
          createdAt: r.createdAt,
          resolvedAt: r.resolvedAt,
          resolution: r.resolution && decrypt(r.resolution),
          canRead: u.safeguarding,
        };
      }),
    );
  }

  @Get(':id/context')
  async context(@CurrentUser() u: AuthUser, @Id() id: string) {
    if (!u.safeguarding) throw new ForbiddenException('Only a safeguarding officer may read reported conversations');
    const report = await this.find(id);
    const { reported } = await this.parties(report);
    await this.prisma.auditLog.create({ data: { actorId: u.id, action: 'safety.read', targetId: id } });
    let rows: { id: string; senderId: string; body: string | null; createdAt: Date; audioSeconds?: number | null }[] = [];
    if (report.assignmentId) {
      rows = await this.prisma.message.findMany({ where: { assignmentId: report.assignmentId }, orderBy: { createdAt: 'desc' }, take: 100 });
    } else if (report.helpId) {
      rows = await this.prisma.helpMessage.findMany({ where: { helpId: report.helpId }, orderBy: { createdAt: 'desc' }, take: 100, omit: { audio: true } });
    } else if (report.groupMessageId) {
      const about = await this.prisma.groupMessage.findUnique({ where: { id: report.groupMessageId } });
      if (about) {
        rows = await this.prisma.groupMessage.findMany({
          where: { groupId: about.groupId, createdAt: { lte: about.createdAt } }, orderBy: { createdAt: 'desc' }, take: 20,
          select: { id: true, senderId: true, body: true, createdAt: true, audioSeconds: true },
        });
      }
    } else if (report.commentId) {
      const comment = await this.prisma.celebrationComment.findUnique({ where: { id: report.commentId } });
      if (comment) rows = [{ ...comment, senderId: comment.userId }];
    }
    return rows.reverse().map((m) => ({
      reported: m.senderId === reported?.id,
      body: m.body ? decrypt(m.body) : '(voice note)',
      // Set when there is a recording to listen to.
      voice: m.audioSeconds ? { id: m.id, seconds: m.audioSeconds } : null,
      createdAt: m.createdAt,
    }));
  }

  // A recording from the reported exchange. The same rule applies as for reading it.
  @Get(':id/audio/:messageId')
  async audio(@CurrentUser() u: AuthUser, @Id() id: string, @Param('messageId', ParseUUIDPipe) messageId: string, @Res() res: Response) {
    if (!u.safeguarding) throw new ForbiddenException('Only a safeguarding officer may hear reported conversations');
    const report = await this.find(id);
    let found: { audio: Uint8Array | null; audioType: string | null } | null = null;
    if (report.helpId) {
      found = await this.prisma.helpMessage.findFirst({ where: { id: messageId, helpId: report.helpId } });
    } else if (report.groupMessageId) {
      const about = await this.prisma.groupMessage.findUnique({ where: { id: report.groupMessageId } });
      if (about) found = await this.prisma.groupMessage.findFirst({ where: { id: messageId, groupId: about.groupId, createdAt: { lte: about.createdAt } } });
    }
    if (!found?.audio || !found.audioType) throw new NotFoundException();
    await this.prisma.auditLog.create({ data: { actorId: u.id, action: 'safety.listen', targetId: id } });
    res.set({ 'content-type': found.audioType, 'cache-control': 'private, no-store' }).send(openVoice(found.audio));
  }

  @HttpCode(204)
  @Post(':id/resolve')
  async resolve(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { resolution, action }: ResolveDto) {
    allowed(u);
    const report = await this.find(id);
    const { reported } = await this.parties(report);
    if (action !== 'NONE' && !reported) throw new BadRequestException('The reported account no longer exists');
    if (action === 'SUSPEND' && reported!.role === 'ADMIN') throw new BadRequestException('An administrator cannot be suspended here');

    await this.prisma.$transaction(async (tx) => {
      if (action === 'SUSPEND') {
        await tx.user.update({ where: { id: reported!.id }, data: { status: 'SUSPENDED' } });
        await tx.session.deleteMany({ where: { userId: reported!.id } });
        await tx.pushSubscription.deleteMany({ where: { userId: reported!.id } });
        if (reported!.consultant) await endConsultantWork(tx, reported!.consultant.id);
      }
      if (action === 'REMOVE_FROM_GROUP') {
        const about = report.groupMessageId ? await tx.groupMessage.findUnique({ where: { id: report.groupMessageId } }) : null;
        if (!about) throw new BadRequestException('This report is not about a group message');
        await tx.groupMessage.update({ where: { id: about.id }, data: { deletedAt: new Date() } });
        await tx.groupMember.updateMany({ where: { groupId: about.groupId, userId: about.senderId }, data: { removedAt: new Date() } });
      }
      // A reported comment comes down whenever any action is taken.
      if (action !== 'NONE' && report.commentId) await tx.celebrationComment.deleteMany({ where: { id: report.commentId } });
      await tx.report.update({ where: { id }, data: { resolvedAt: new Date(), resolvedById: u.id, resolution: encrypt(`${action}: ${resolution}`) } });
      await tx.auditLog.create({ data: { actorId: u.id, action: `safety.${action.toLowerCase()}`, targetId: id } });
    });
    if (action === 'SUSPEND') await this.confessions.matchWaiting();
  }

  private async find(id: string) {
    const found = await this.prisma.report.findUnique({ where: { id } });
    if (!found) throw new NotFoundException();
    return found;
  }

  // Who reported, and whom the report is about.
  private async parties(r: Report) {
    let other: string | undefined;
    if (r.assignmentId) {
      const a = await this.prisma.assignment.findUnique({ where: { id: r.assignmentId }, include: { confession: true, consultant: true } });
      if (a) other = a.confession.userId === r.reporterId ? a.consultant.userId : a.confession.userId;
    } else if (r.helpId) {
      const h = await this.prisma.helpRequest.findUnique({ where: { id: r.helpId }, include: { consultant: true } });
      if (h) other = h.userId === r.reporterId ? h.consultant?.userId : h.userId;
    } else if (r.groupMessageId) {
      other = (await this.prisma.groupMessage.findUnique({ where: { id: r.groupMessageId }, select: { senderId: true } }))?.senderId;
    } else if (r.commentId) {
      other = (await this.prisma.celebrationComment.findUnique({ where: { id: r.commentId }, select: { userId: true } }))?.userId;
    }
    const select = { id: true, publicId: true, role: true, consultant: { select: { id: true, displayName: true } } };
    const [reporter, reported] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: r.reporterId }, select: { publicId: true } }),
      other ? this.prisma.user.findUnique({ where: { id: other }, select }) : null,
    ]);
    return { reporter: reporter?.publicId ?? 'Deleted account', reported };
  }
}
