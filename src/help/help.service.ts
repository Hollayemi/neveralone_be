import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { decrypt, encrypt } from '../common/crypto.js';
import { RealtimeService } from '../common/realtime.service.js';
import { openVoice, sealVoice } from '../common/voice.js';
import { local } from '../common/time.js';
import { Prisma, type HelpKind, type HelpMessage, type HelpRequest } from '../generated/prisma/client.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SiteService } from '../site/site.service.js';

const HOUR_MS = 60 * 60 * 1000;
const ready = { status: 'APPROVED' as const, conductAcceptedAt: { not: null }, user: { status: 'ACTIVE' as const, adultConfirmedAt: { not: null } } };

// Help at the moment of need. It is free and needs no case.
@Injectable()
export class HelpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotifyService,
    private readonly realtime: RealtimeService,
    private readonly site: SiteService,
  ) {}

  // Consultants who switched "on call" on, or whose committed hours include now.
  async onCall() {
    const { weekHour } = local((await this.site.all()).timezone);
    return this.prisma.consultant.findMany({ where: { ...ready, OR: [{ onCall: true }, { shifts: { has: weekHour } }] }, select: { userId: true } });
  }

  async create(userId: string, kind: HelpKind) {
    const open = await this.current(userId);
    if (open && open.status !== 'CLOSED') return open;
    try {
      await this.prisma.helpRequest.create({ data: { userId, kind } });
    } catch (error) {
      // Two taps at once: the database allows only one open request.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      return this.current(userId);
    }
    const [own, duty] = await Promise.all([
      this.prisma.consultant.findMany({ where: { ...ready, assignments: { some: { status: 'ACTIVE', confession: { userId } } } }, select: { userId: true } }),
      this.onCall(),
    ]);
    // With nobody on duty there is no reason to wait before asking everyone.
    const everyone = duty.length ? [] : await this.prisma.consultant.findMany({ where: ready, select: { userId: true } });
    await this.alert([...own, ...duty, ...everyone].map((c) => c.userId).filter((id) => id !== userId));
    return this.current(userId);
  }

  async current(userId: string) {
    const found = await this.prisma.helpRequest.findFirst({
      where: { userId, createdAt: { gt: new Date(Date.now() - 24 * HOUR_MS) } },
      orderBy: { createdAt: 'desc' },
      include: { consultant: { select: { displayName: true } } },
    });
    if (!found) return null;
    const { id, kind, status, createdAt, escalatedAt } = found;
    return { id, kind, status, createdAt, escalated: !!escalatedAt, consultant: found.consultant?.displayName ?? null };
  }

  async queue(userId: string) {
    const rows = await this.prisma.helpRequest.findMany({
      where: {
        userId: { not: userId },
        OR: [{ status: 'WAITING' }, { status: 'ACTIVE', consultant: { userId } }],
      },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { publicId: true } } },
    });
    return rows.map(({ id, kind, status, createdAt, user }) => ({ id, kind, status, createdAt, publicId: user.publicId }));
  }

  async accept(userId: string, id: string) {
    const consultant = await this.prisma.consultant.findFirst({ where: { userId, ...ready } });
    if (!consultant) throw new BadRequestException('Accept the code of conduct in your consultant settings first');
    const { count } = await this.prisma.helpRequest.updateMany({
      where: { id, status: 'WAITING', userId: { not: userId } },
      data: { status: 'ACTIVE', consultantId: consultant.id, acceptedAt: new Date() },
    });
    if (!count) throw new ConflictException('Someone else has already answered');
    const { userId: owner } = await this.prisma.helpRequest.findUniqueOrThrow({ where: { id } });
    this.realtime.emit([owner], 'help:changed', { id });
    await this.notify.send([owner], { category: 'urgent', title: 'Someone is here for you', url: '/me/help' });
  }

  async messages(userId: string, id: string) {
    await this.access(userId, id);
    const rows = await this.prisma.helpMessage.findMany({ where: { helpId: id }, orderBy: { createdAt: 'asc' }, take: 200, omit: { audio: true } });
    return rows.map((m) => this.view(m, userId));
  }

  async send(userId: string, id: string, body: string) {
    return this.post(userId, id, { body: encrypt(body) });
  }

  async voice(userId: string, id: string, data: Buffer, seconds: number) {
    return this.post(userId, id, sealVoice(data, seconds));
  }

  async audio(userId: string, id: string, messageId: string) {
    await this.access(userId, id);
    const found = await this.prisma.helpMessage.findFirst({ where: { id: messageId, helpId: id } });
    if (!found?.audio || !found.audioType) throw new NotFoundException();
    return { type: found.audioType, data: openVoice(found.audio) };
  }

  private async post(userId: string, id: string, data: { body?: string; audio?: Buffer<ArrayBuffer>; audioType?: string; audioSeconds?: number }) {
    const { help, other } = await this.access(userId, id);
    if (help.status === 'CLOSED') throw new ConflictException('This conversation has ended');
    const saved = await this.prisma.helpMessage.create({ data: { ...data, helpId: id, senderId: userId }, omit: { audio: true } });
    if (other) {
      this.realtime.emit([other], 'help:message', { helpId: id, ...this.view(saved, other) });
      void this.notify.send([other], { category: 'urgent', title: 'You have a new message', url: other === help.userId ? '/me/help' : `/me/help?id=${id}` });
    }
    return this.view(saved, userId);
  }

  async close(userId: string, id: string) {
    const { other } = await this.access(userId, id);
    await this.prisma.helpRequest.updateMany({ where: { id, status: { not: 'CLOSED' } }, data: { status: 'CLOSED', closedAt: new Date() } });
    this.realtime.emit([userId, ...(other ? [other] : [])], 'help:changed', { id });
  }

  async report(userId: string, id: string, reason: string) {
    await this.access(userId, id);
    await this.prisma.report.create({ data: { reporterId: userId, helpId: id, reason: encrypt(reason) } });
    await this.notify.admins({ category: 'urgent', title: 'A safety report needs review', url: '/admin/safety' }, true);
  }

  // Run by the scheduler. Unanswered requests are pushed to everyone, then eventually closed.
  async sweep() {
    const minutes = await this.site.number('helpEscalateMinutes');
    const late = await this.prisma.helpRequest.findMany({
      where: { status: 'WAITING', escalatedAt: null, createdAt: { lt: new Date(Date.now() - minutes * 60_000) } },
    });
    for (const help of late) {
      await this.prisma.helpRequest.update({ where: { id: help.id }, data: { escalatedAt: new Date() } });
      const all = await this.prisma.consultant.findMany({ where: ready, select: { userId: true } });
      await this.alert(all.map((c) => c.userId).filter((id) => id !== help.userId));
      await this.notify.admins({ category: 'urgent', title: 'Someone is still waiting for help', url: '/admin' });
      this.realtime.emit([help.userId], 'help:changed', { id: help.id });
    }
    const idle = new Date(Date.now() - 12 * HOUR_MS);
    await this.prisma.helpRequest.updateMany({
      where: {
        OR: [
          { status: 'WAITING', createdAt: { lt: new Date(Date.now() - 3 * HOUR_MS) } },
          { status: 'ACTIVE', acceptedAt: { lt: idle }, messages: { none: { createdAt: { gt: idle } } } },
        ],
      },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
  }

  private async alert(userIds: string[]) {
    this.realtime.emit(userIds, 'help:new', {});
    await this.notify.send(userIds, { category: 'urgent', title: 'Someone needs support now', url: '/me/home' });
  }

  private async access(userId: string, id: string) {
    const help: (HelpRequest & { consultant: { userId: string } | null }) | null = await this.prisma.helpRequest.findFirst({
      where: { id, OR: [{ userId }, { consultant: { userId, status: 'APPROVED' } }] },
      include: { consultant: { select: { userId: true } } },
    });
    if (!help) throw new NotFoundException();
    const other = help.userId === userId ? help.consultant?.userId : help.userId;
    return { help, other };
  }

  private view(m: Omit<HelpMessage, 'audio'>, userId: string) {
    return { id: m.id, mine: m.senderId === userId, body: m.body && decrypt(m.body), voiceSeconds: m.audioSeconds, createdAt: m.createdAt };
  }
}
