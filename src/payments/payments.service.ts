import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { addMonths, DAY_MS } from '../common/time.js';
import { ConfessionsService } from '../confessions/confessions.service.js';
import type { Confession } from '../generated/prisma/client.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SiteService } from '../site/site.service.js';
import { PaystackService } from './paystack.service.js';

// How long before the end someone may pay for the next period.
export const RENEW_WINDOW_MS = 14 * DAY_MS;

export const renewable = (c: Pick<Confession, 'status' | 'coveredUntil'>) =>
  ['AWAITING_ASSIGNMENT', 'OFFERED', 'ASSIGNED'].includes(c.status) &&
  !!c.coveredUntil && c.coveredUntil.getTime() < Date.now() + RENEW_WINDOW_MS;

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly confessions: ConfessionsService,
    private readonly paystack: PaystackService,
    private readonly notify: NotifyService,
    private readonly site: SiteService,
  ) {}
  

  prices() {
    return this.prisma.price.findMany({ orderBy: { currency: 'asc' } });
  }

  async start(userId: string, confessionId: string, currency: string) {
    const confession = await this.prisma.confession.findFirst({ where: { id: confessionId, userId } });
    const price = await this.prisma.price.findUnique({ where: { currency } });
    if (!confession || !price) throw new NotFoundException();
    if (confession.status !== 'AWAITING_PAYMENT' && !renewable(confession)) throw new ConflictException('There is nothing to pay for on this case yet');

    const reference = randomUUID();
    await this.prisma.payment.create({ data: { confessionId, reference, currency, amount: price.amount } });
    const url = await this.paystack.initialize({
      email: `${reference}@${env.paymentEmailDomain}`,
      amount: price.amount,
      currency,
      reference,
      callback_url: `${env.corsOrigins[0]}/me/pay?reference=${reference}`,
    });
    return { url };
  }

  // Safe to call any number of times: the browser and the webhook both do.
  async confirm(reference: string) {
    let payment = await this.prisma.payment.findUnique({ where: { reference } });
    if (!payment) throw new NotFoundException();
    if (!payment.paidAt) {
      if (!(await this.paystack.succeeded(payment))) return { paid: false, refunding: false };
      await this.apply(reference);
      payment = await this.prisma.payment.findUniqueOrThrow({ where: { reference } });
    }
    if (payment.refundStatus !== 'NONE') return { paid: true, refunding: true };
    const confession = payment.confessionId ? await this.prisma.confession.findUnique({ where: { id: payment.confessionId } }) : null;
    // Does nothing unless the case is still waiting for someone.
    if (confession?.status === 'AWAITING_ASSIGNMENT') await this.confessions.autoMatch(confession.userId, confession.id);
    return { paid: true, refunding: false };
  }

  // Records the money once and gives it effect, or marks it to be returned.
  private async apply(reference: string) {
    const months = await this.site.number('coverMonths');
    const refund = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.payment.updateMany({ where: { reference, paidAt: null }, data: { paidAt: new Date() } });
      if (!count) return null;
      const { confessionId } = await tx.payment.findUniqueOrThrow({ where: { reference } });
      const found = confessionId ? await tx.confession.findUnique({ where: { id: confessionId } }) : null;
      if (found && found.status === 'AWAITING_PAYMENT') {
        const claimed = await tx.confession.updateMany({ where: { id: found.id, status: 'AWAITING_PAYMENT' }, data: { status: 'AWAITING_ASSIGNMENT' } });
        if (claimed.count) return null;
      } else if (found && renewable(found)) {
        const from = new Date(Math.max(Date.now(), found.coveredUntil!.getTime()));
        const claimed = await tx.confession.updateMany({
          where: { id: found.id, status: found.status, coveredUntil: found.coveredUntil },
          data: { coveredUntil: addMonths(from, months) },
        });
        if (claimed.count) return null;
      }
      const reason = !found || ['WITHDRAWN', 'CLOSED'].includes(found.status) ? 'Case was already closed' : 'Already paid';
      await tx.payment.update({ where: { reference }, data: { refundStatus: 'NEEDED', refundReason: reason } });
      return reason;
    });
    if (refund) await this.refund(reference);
  }

  async refund(reference: string) {
    // Claimed first, so two requests cannot send the money back twice.
    const { count } = await this.prisma.payment.updateMany({
      where: { reference, paidAt: { not: null }, refundStatus: { in: ['NONE', 'NEEDED', 'FAILED'] } },
      data: { refundStatus: 'REQUESTED' },
    });
    if (!count) throw new BadRequestException('This payment cannot be refunded');
    try {
      await this.paystack.refund(reference);
      if (this.paystack.simulated) await this.settle(reference, true);
    } catch {
      await this.settle(reference, false);
      await this.notify.admins({ category: 'urgent', title: 'A refund needs your attention', url: '/admin' });
    }
  }

  async settle(reference: string, done: boolean) {
    await this.prisma.payment.updateMany({
      where: { reference, refundStatus: { in: ['REQUESTED', 'FAILED'] } },
      data: done ? { refundStatus: 'REFUNDED', refundedAt: new Date() } : { refundStatus: 'FAILED' },
    });
  }

  async manualRefund(reference: string, reason: string) {
    await this.prisma.payment.updateMany({ where: { reference, refundStatus: 'NONE' }, data: { refundReason: reason } });
    await this.refund(reference);
  }

  list() {
    return this.prisma.payment.findMany({
      where: { paidAt: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        reference: true, currency: true, amount: true, paidAt: true, refundStatus: true, refundReason: true,
        confession: { select: { status: true, coveredUntil: true, user: { select: { publicId: true } } } },
      },
    });
  }
}
