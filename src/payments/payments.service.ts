import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { addMonths, DAY_MS } from '../common/time.js';
import { ConfessionsService } from '../confessions/confessions.service.js';
import type { Confession } from '../generated/prisma/client.js';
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
      if (!(await this.paystack.succeeded(payment))) return { paid: false };
      await this.apply(reference);
      payment = await this.prisma.payment.findUniqueOrThrow({ where: { reference } });
    }
    const confession = payment.confessionId ? await this.prisma.confession.findUnique({ where: { id: payment.confessionId } }) : null;
    // Does nothing unless the case is still waiting for someone.
    if (confession?.status === 'AWAITING_ASSIGNMENT') await this.confessions.autoMatch(confession.userId, confession.id);
    return { paid: true };
  }

  // Payments are not refundable, so money that arrives always buys service: it starts the case,
  // reopens one that was closed while the payment was on its way, or adds time.
  private async apply(reference: string) {
    const months = await this.site.number('coverMonths');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.payment.updateMany({ where: { reference, paidAt: null }, data: { paidAt: new Date() } });
      if (!count) return;
      const { confessionId } = await tx.payment.findUniqueOrThrow({ where: { reference } });
      if (!confessionId) return;
      // Locked, so two payments arriving together each add their own time.
      await tx.$queryRaw`SELECT 1 FROM "Confession" WHERE id = ${confessionId}::uuid FOR UPDATE`;
      const found = await tx.confession.findUniqueOrThrow({ where: { id: confessionId } });
      const reopen = ['AWAITING_PAYMENT', 'WITHDRAWN', 'CLOSED'].includes(found.status);
      // Before anyone has accepted there is no end date yet. Acceptance counts every payment.
      const from = found.coveredUntil && new Date(Math.max(Date.now(), found.coveredUntil.getTime()));
      await tx.confession.update({
        where: { id: confessionId },
        data: { ...(reopen && { status: 'AWAITING_ASSIGNMENT' }), ...(from && { coveredUntil: addMonths(from, months) }) },
      });
    });
  }

  list() {
    return this.prisma.payment.findMany({
      where: { paidAt: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        reference: true, currency: true, amount: true, paidAt: true,
        confession: { select: { status: true, coveredUntil: true, user: { select: { publicId: true } } } },
      },
    });
  }
}
