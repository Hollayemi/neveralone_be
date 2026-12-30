import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { decrypt, encrypt } from '../common/crypto.js';
import { addMonths, DAY_MS } from '../common/time.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SiteService } from '../site/site.service.js';
import type { CreateConfessionDto } from './confessions.dto.js';

// A consultant who let an offer lapse may be asked again after this long. One who declined never is.
const EXPIRED_RETRY_MS = 2 * DAY_MS;
const STUCK_AFTER_MS = 60 * 60 * 1000;

const covered = (): Prisma.ConfessionWhereInput => ({ OR: [{ coveredUntil: null }, { coveredUntil: { gt: new Date() } }] });

@Injectable()
export class ConfessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: ConversationsService,
    private readonly notify: NotifyService,
    private readonly site: SiteService,
  ) {}

  async matchWaiting() {
    const waiting = await this.prisma.confession.findMany({ where: { status: 'AWAITING_ASSIGNMENT', ...covered() }, orderBy: { createdAt: 'asc' } });
    for (const c of waiting) {
      if (await this.autoMatch(c.userId, c.id)) continue;
      if (c.stuckNoticeAt || c.createdAt > new Date(Date.now() - STUCK_AFTER_MS)) continue;
      await this.prisma.confession.update({ where: { id: c.id }, data: { stuckNoticeAt: new Date() } });
      await this.notify.admins({ category: 'urgent', title: 'A case needs your attention', url: '/admin' });
    }
  }

  // Lapsed offers go back to the queue so nobody is left waiting on one person.
  async expireOffers() {
    const cutoff = new Date(Date.now() - (await this.site.number('offerHours')) * 60 * 60 * 1000);
    const stale = await this.prisma.assignment.findMany({ where: { status: 'OFFERED', createdAt: { lt: cutoff } } });
    for (const offer of stale) {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.assignment.updateMany({ where: { id: offer.id, status: 'OFFERED' }, data: { status: 'EXPIRED' } });
        if (!count) return;
        await tx.confession.updateMany({ where: { id: offer.confessionId, status: 'OFFERED' }, data: { status: 'AWAITING_ASSIGNMENT' } });
      });
    }
  }

  async autoMatch(userId: string, id: string) {
    // With nobody free, the case simply stays in the queue.
    return this.assign(userId, id).then(() => true, () => false);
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
      select: { id: true, categories: true, status: true, createdAt: true, coveredUntil: true, assignments: { select: { id: true, status: true } } },
    });
  }

  async get(userId: string, id: string) {
    const found = await this.prisma.confession.findFirst({ where: { id, userId } });
    if (!found) throw new NotFoundException();
    return { id, categories: found.categories, status: found.status, body: decrypt(found.body) };
  }

  // Offers a waiting case to a chosen consultant, or to the best match. It never replaces a current consultant.
  async assign(userId: string, id: string, consultantId?: string, actorId = userId) {
    const confession = await this.prisma.confession.findFirst({
      where: { id, userId, status: 'AWAITING_ASSIGNMENT' },
      include: { assignments: true },
    });
    if (!confession) throw new NotFoundException();

    const retryAfter = new Date(Date.now() - EXPIRED_RETRY_MS);
    const tried = confession.assignments.filter((a) => a.status !== 'EXPIRED' || a.createdAt > retryAfter).map((a) => a.consultantId);
    const candidates = await this.prisma.consultant.findMany({
      where: {
        id: consultantId ? { equals: consultantId, notIn: tried } : { notIn: tried },
        userId: { not: userId },
        status: 'APPROVED',
        available: true,
        conductAcceptedAt: { not: null },
        user: { status: 'ACTIVE', adultConfirmedAt: { not: null } },
      },
      include: { _count: { select: { assignments: { where: { status: { in: ['OFFERED', 'ACTIVE'] }, confession: covered() } } } } },
    });
    // Prefer more matching areas, then the lighter workload.
    const score = (c: (typeof candidates)[number]) =>
      (40 * c.expertise.filter((e) => confession.categories.includes(e)).length) / confession.categories.length -
      (20 * c._count.assignments) / c.maxCases;
    const best = candidates.filter((c) => c._count.assignments < c.maxCases).sort((a, b) => score(b) - score(a))[0];
    if (!best) throw new ConflictException('No suitable consultant is available right now');

    await this.prisma.$transaction(async (tx) => {
      // Claiming the status first means two requests cannot both make an offer.
      const { count } = await tx.confession.updateMany({ where: { id, status: 'AWAITING_ASSIGNMENT' }, data: { status: 'OFFERED' } });
      if (!count) throw new ConflictException('This case is no longer waiting');
      await tx.assignment.create({ data: { confessionId: id, consultantId: best.id } });
      await tx.auditLog.create({ data: { actorId, action: 'case.offered', targetId: id } });
    });
    await this.notify.send([best.userId], { category: 'urgent', title: 'Someone is waiting for your reply', url: '/me/home' });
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

  // Consultants see only categories until they accept. After that they also see how the person is doing.
  async cases(userId: string) {
    const rows = await this.prisma.assignment.findMany({
      where: { consultant: { userId, status: 'APPROVED' }, status: { in: ['OFFERED', 'ACTIVE'] } },
      orderBy: { createdAt: 'desc' },
      include: {
        confession: {
          include: {
            user: {
              select: {
                publicId: true,
                journeys: { where: { shareWithConsultant: true }, include: { days: { orderBy: { day: 'desc' }, take: 14 } } },
              },
            },
            plans: { include: { checkIns: { orderBy: { createdAt: 'desc' }, take: 5 } } },
          },
        },
      },
    });
    return rows.map(({ id, status, createdAt, confession: c }) => {
      const active = status === 'ACTIVE';
      return {
        id,
        status,
        createdAt,
        coveredUntil: c.coveredUntil,
        confession: { categories: c.categories, user: { publicId: c.user.publicId } },
        checkIns: active
          ? c.plans
              .flatMap((p) => p.checkIns.map((i) => ({ goal: decrypt(p.goal), response: i.response, note: i.note && decrypt(i.note), createdAt: i.createdAt })))
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, 5)
          : [],
        journeys: active
          ? c.user.journeys.map((j) => ({ title: decrypt(j.title), days: j.days.map((d) => ({ day: d.day, status: d.status })) }))
          : [],
      };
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
        assignments: { select: { consultantId: true, status: true } },
      },
    });
  }

  async match(adminId: string, id: string, consultantId: string) {
    const found = await this.prisma.confession.findFirst({ where: { id, status: 'AWAITING_ASSIGNMENT' } });
    if (!found) throw new NotFoundException();
    return this.assign(found.userId, id, consultantId, adminId);
  }

  async respond(userId: string, assignmentId: string, accept: boolean) {
    const months = await this.site.number('coverMonths');
    const { offer, first } = await this.prisma.$transaction(async (tx) => {
      const where = { id: assignmentId, status: 'OFFERED' as const, consultant: { userId, status: 'APPROVED' as const } };
      const offer = await tx.assignment.findFirst({ where, include: { confession: true } });
      if (!offer) throw new NotFoundException();
      const { count } = await tx.assignment.updateMany({ where, data: { status: accept ? 'ACTIVE' : 'DECLINED' } });
      if (!count) throw new NotFoundException();
      // The paid period starts when someone first accepts, not while the person is still waiting.
      const start = accept && !offer.confession.coveredUntil;
      await tx.confession.update({
        where: { id: offer.confessionId },
        data: { status: accept ? 'ASSIGNED' : 'AWAITING_ASSIGNMENT', ...(start && { coveredUntil: addMonths(new Date(), months * Math.max(1, await tx.payment.count({ where: { confessionId: offer.confessionId, paidAt: { not: null } } }))) }) },
      });
      await tx.auditLog.create({ data: { actorId: userId, action: accept ? 'case.accepted' : 'case.declined', targetId: assignmentId } });
      // The submission opens the conversation. It is already encrypted.
      const first = accept ? await tx.message.create({ data: { assignmentId, senderId: offer.confession.userId, body: offer.confession.body } }) : null;
      return { offer, first };
    });
    if (!first) {
      await this.autoMatch(offer.confession.userId, offer.confessionId);
      return;
    }
    await this.conversations.announce(userId, first);
    await this.notify.send([offer.confession.userId], { category: 'messages', title: 'You have something new', url: `/me/messages?c=${assignmentId}` });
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
