import { ConflictException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { decrypt, encrypt } from '../common/crypto.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateConfessionDto } from './confessions.dto.js';

@Injectable()
export class ConfessionsService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: ConversationsService,
  ) {}

  // Picks up cases left waiting after a decline, or when a consultant becomes available.
  onModuleInit() {
    this.timer = setInterval(() => void this.matchWaiting().catch(() => undefined), 60_000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  async matchWaiting() {
    const waiting = await this.prisma.confession.findMany({ where: { status: 'AWAITING_ASSIGNMENT' }, orderBy: { createdAt: 'asc' } });
    for (const c of waiting) await this.autoMatch(c.userId, c.id);
  }
  async autoMatch(userId: string, id: string) {
    // With nobody free, the case simply stays in the queue.
    await this.assign(userId, id).catch(() => undefined);
  }

  async create(userId: string, { categories, body }: CreateConfessionDto) {
    return this.prisma.confession.create({
      data: { userId, categories, body: encrypt(body), status: 'AWAITING_PAYMENT' },
      select: { id: true, status: true },
    });
  }

  list(userId: string) {
    return this.prisma.confession.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, categories: true, status: true, createdAt: true, assignments: { select: { id: true, status: true } } },
    });
  }

  async get(userId: string, id: string) {
    const found = await this.prisma.confession.findFirst({ where: { id, userId } });
    if (!found) throw new NotFoundException();
    return { id, categories: found.categories, status: found.status, body: decrypt(found.body) };
  }

  // Offers the case to a chosen consultant, or to the best match. A new offer replaces the current consultant.
  async assign(userId: string, id: string, consultantId?: string, actorId = userId) {
    const confession = await this.prisma.confession.findFirst({
      where: { id, userId, status: { in: ['AWAITING_ASSIGNMENT', 'OFFERED', 'ASSIGNED'] } },
      include: { assignments: true },
    });
    if (!confession) throw new NotFoundException();

    const tried = confession.assignments.map((a) => a.consultantId);
    const candidates = await this.prisma.consultant.findMany({
      where: {
        id: consultantId ? { equals: consultantId, notIn: tried } : { notIn: tried },
        userId: { not: userId },
        status: 'APPROVED',
        available: true,
      },
      include: { _count: { select: { assignments: { where: { status: { in: ['OFFERED', 'ACTIVE'] } } } } } },
    });
    // Prefer more matching areas, then the lighter workload.
    const score = (c: (typeof candidates)[number]) =>
      (40 * c.expertise.filter((e) => confession.categories.includes(e)).length) / confession.categories.length -
      (20 * c._count.assignments) / c.maxCases;
    const best = candidates.filter((c) => c._count.assignments < c.maxCases).sort((a, b) => score(b) - score(a))[0];
    if (!best) throw new ConflictException('No suitable consultant is available right now');

    await this.prisma.$transaction([
      this.prisma.assignment.updateMany({ where: { confessionId: id, status: { in: ['OFFERED', 'ACTIVE'] } }, data: { status: 'ENDED' } }),
      this.prisma.assignment.create({ data: { confessionId: id, consultantId: best.id } }),
      this.prisma.confession.update({ where: { id }, data: { status: 'OFFERED' } }),
      this.prisma.auditLog.create({ data: { actorId, action: 'case.offered', targetId: id } }),
    ]);
    return { status: 'OFFERED' };
  }

  async withdraw(userId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.confession.updateMany({
        where: { id, userId, status: { notIn: ['WITHDRAWN', 'CLOSED'] } },
        data: { status: 'WITHDRAWN' },
      });
      if (!count) throw new NotFoundException();
      await tx.assignment.updateMany({ where: { confessionId: id, status: { in: ['OFFERED', 'ACTIVE'] } }, data: { status: 'ENDED' } });
    });
  }

  // Consultants see only categories until they accept.
  cases(userId: string) {
    return this.prisma.assignment.findMany({
      where: { consultant: { userId, status: 'APPROVED' }, status: { in: ['OFFERED', 'ACTIVE'] } },
      select: { id: true, status: true, createdAt: true, confession: { select: { categories: true, user: { select: { publicId: true } } } } },
    });
  }

  // Cases nobody is working on. The text is not exposed to admins.
  waiting() {
    return this.prisma.confession.findMany({
      where: { status: 'AWAITING_ASSIGNMENT' },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        categories: true,
        createdAt: true,
        user: { select: { publicId: true } },
        assignments: { select: { consultantId: true } },
      },
    });
  }

  async match(adminId: string, id: string, consultantId: string) {
    const found = await this.prisma.confession.findFirst({ where: { id, status: 'AWAITING_ASSIGNMENT' } });
    if (!found) throw new NotFoundException();
    return this.assign(found.userId, id, consultantId, adminId);
  }

  async respond(userId: string, assignmentId: string, accept: boolean) {
    const first = await this.prisma.$transaction(async (tx) => {
      const where = { id: assignmentId, status: 'OFFERED' as const, consultant: { userId, status: 'APPROVED' as const } };
      const offer = await tx.assignment.findFirst({ where, include: { confession: true } });
      if (!offer) throw new NotFoundException();
      const { count } = await tx.assignment.updateMany({ where, data: { status: accept ? 'ACTIVE' : 'DECLINED' } });
      if (!count) throw new NotFoundException();
      await tx.confession.update({ where: { id: offer.confessionId }, data: { status: accept ? 'ASSIGNED' : 'AWAITING_ASSIGNMENT' } });
      await tx.auditLog.create({ data: { actorId: userId, action: accept ? 'case.accepted' : 'case.declined', targetId: assignmentId } });
      // The submission opens the conversation. It is already encrypted.
      if (!accept) return null;
      return tx.message.create({ data: { assignmentId, senderId: offer.confession.userId, body: offer.confession.body } });
    });
    if (first) await this.conversations.announce(userId, first);
  }

  async caseBody(userId: string, assignmentId: string) {
    const found = await this.prisma.assignment.findFirst({
      where: { id: assignmentId, status: 'ACTIVE', consultant: { userId, status: 'APPROVED' } },
      include: { confession: true },
    });
    if (!found) throw new NotFoundException();
    await this.prisma.auditLog.create({ data: { actorId: userId, action: 'case.read', targetId: assignmentId } });
    return { categories: found.confession.categories, body: decrypt(found.confession.body) };
  }
}
