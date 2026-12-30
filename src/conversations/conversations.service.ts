import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { decrypt, encrypt } from '../common/crypto.js';
import { RealtimeService } from '../common/realtime.service.js';
import type { Message, Prisma } from '../generated/prisma/client.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { MessageDto } from './conversations.dto.js';

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly notify: NotifyService,
  ) {}

  // The owner keeps history after reassignment. A consultant has access only while active.
  private visibleTo(userId: string): Prisma.AssignmentWhereInput {
    return {
      OR: [
        { confession: { userId }, status: { in: ['ACTIVE', 'ENDED'] } },
        { consultant: { userId, status: 'APPROVED' }, status: 'ACTIVE' },
      ],
    };
  }

  private async access(userId: string, id: string) {
    const found = await this.prisma.assignment.findFirst({
      where: { id, ...this.visibleTo(userId) },
      include: { confession: true, consultant: true },
    });
    if (!found) throw new NotFoundException();
    const owner = found.confession.userId;
    // A removed or suspended consultant receives no live events.
    const consultantActive = found.status === 'ACTIVE' && found.consultant.status === 'APPROVED';
    const expired = !!found.confession.coveredUntil && found.confession.coveredUntil < new Date();
    return {
      status: found.status,
      expired,
      owner,
      confessionId: found.confessionId,
      participants: consultantActive ? [owner, found.consultant.userId] : [owner],
    };
  }

  list(userId: string) {
    return this.prisma.assignment.findMany({
      where: this.visibleTo(userId),
      select: {
        id: true,
        status: true,
        consultant: { select: { displayName: true } },
        confession: { select: { coveredUntil: true, user: { select: { publicId: true } } } },
        _count: { select: { messages: { where: { senderId: { not: userId }, readAt: null } } } },
      },
    });
  }

  async messages(userId: string, id: string) {
    await this.access(userId, id);
    const rows = await this.prisma.message.findMany({ where: { assignmentId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.reverse().map((m) => this.view(m, userId));
  }

  async send(userId: string, id: string, { body, clientId }: MessageDto) {
    const { status, participants, expired } = await this.access(userId, id);
    if (status !== 'ACTIVE') throw new ForbiddenException('This conversation is closed');
    if (expired) throw new ForbiddenException('The paid period has ended. Renew to keep writing. Urgent help stays free.');

    const data = { assignmentId: id, senderId: userId, body: encrypt(body), clientId };
    // Upsert makes a repeated clientId return the saved message instead of adding another.
    const saved = clientId
      ? await this.prisma.message.upsert({ where: { senderId_clientId: { senderId: userId, clientId } }, create: data, update: {} })
      : await this.prisma.message.create({ data });
    if (saved.assignmentId !== id) throw new ConflictException('clientId already used');

    for (const to of participants) this.realtime.emit([to], 'message:new', { conversationId: id, ...this.view(saved, to) });
    // Not awaited, so a slow alert provider never delays the message.
    void this.notify.send(participants.filter((p) => p !== userId), { category: 'messages', title: 'You have a new message', url: `/me/messages?c=${id}` });
    return this.view(saved, userId);
  }

  // Pushes a message saved elsewhere to everyone in the conversation.
  async announce(userId: string, saved: Message) {
    const { participants } = await this.access(userId, saved.assignmentId);
    for (const to of participants) this.realtime.emit([to], 'message:new', { conversationId: saved.assignmentId, ...this.view(saved, to) });
  }

  async delivered(userId: string, id: string) {
    const { participants } = await this.access(userId, id);
    const at = new Date();
    const { count } = await this.prisma.message.updateMany({
      where: { assignmentId: id, senderId: { not: userId }, deliveredAt: null },
      data: { deliveredAt: at },
    });
    if (count) this.notifyOthers(participants, userId, 'message:delivered', id, at);
  }

  async read(userId: string, id: string) {
    const { participants } = await this.access(userId, id);
    const at = new Date();
    const { count } = await this.prisma.message.updateMany({
      where: { assignmentId: id, senderId: { not: userId }, readAt: null },
      data: { readAt: at },
    });
    if (count) this.notifyOthers(participants, userId, 'conversation:read', id, at);
  }

  // Only the person who shared the case can end it.
  async close(userId: string, id: string) {
    const { owner, confessionId, participants } = await this.access(userId, id);
    if (owner !== userId) throw new ForbiddenException('Only the person who opened this case can close it');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.assignment.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'ENDED' } });
      if (!count) throw new ConflictException('This conversation is already closed');
      await tx.confession.update({ where: { id: confessionId }, data: { status: 'CLOSED' } });
    });
    this.realtime.emit(participants, 'conversation:closed', { conversationId: id });
  }

  async report(userId: string, id: string, reason: string) {
    await this.access(userId, id);
    await this.prisma.report.create({ data: { reporterId: userId, assignmentId: id, reason: encrypt(reason) } });
    await this.notify.admins({ category: 'urgent', title: 'A safety report needs review', url: '/admin/safety' }, true);
  }

  private notifyOthers(participants: string[], userId: string, name: string, conversationId: string, at: Date) {
    this.realtime.emit(participants.filter((p) => p !== userId), name, { conversationId, at });
  }

  private view(m: Message, userId: string) {
    const { id, clientId, createdAt, deliveredAt, readAt } = m;
    const mine = m.senderId === userId;
    return { id, mine, body: decrypt(m.body), clientId: mine ? clientId : null, createdAt, deliveredAt, readAt };
  }
}
