import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { ConfessionsService } from '../confessions/confessions.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const simulated = () => !env.paystackKey && !env.isProduction;

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly confessions: ConfessionsService,
  ) {}

  prices() {
    return this.prisma.price.findMany({ orderBy: { currency: 'asc' } });
  }

  async start(userId: string, confessionId: string, currency: string) {
    const confession = await this.prisma.confession.findFirst({ where: { id: confessionId, userId, status: 'AWAITING_PAYMENT' } });
    const price = await this.prisma.price.findUnique({ where: { currency } });
    if (!confession || !price) throw new NotFoundException();

    const reference = randomUUID();
    await this.prisma.payment.create({ data: { confessionId, reference, currency, amount: price.amount } });
    const returnUrl = `${env.corsOrigins[0]}/me/pay?reference=${reference}`;
    if (simulated()) return { url: returnUrl };

    const data = await this.paystack('/transaction/initialize', {
      email: `${reference}@${env.paymentEmailDomain}`,
      amount: price.amount,
      currency,
      reference,
      callback_url: returnUrl,
    });
    return { url: data.authorization_url as string };
  }

  // Trusts only the provider's own answer, never the browser or the webhook body.
  async confirm(reference: string) {
    const payment = await this.prisma.payment.findUnique({ where: { reference }, include: { confession: true } });
    if (!payment) throw new NotFoundException();
    if (!payment.paidAt) {
      if (!simulated()) {
        const data = await this.paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
        if (data.status !== 'success' || data.currency !== payment.currency || Number(data.amount) < payment.amount) {
          return { paid: false };
        }
      }
      await this.prisma.$transaction([
        this.prisma.payment.update({ where: { reference }, data: { paidAt: new Date() } }),
        this.prisma.confession.updateMany({ where: { id: payment.confessionId, status: 'AWAITING_PAYMENT' }, data: { status: 'AWAITING_ASSIGNMENT' } }),
      ]);
    }
    await this.confessions.autoMatch(payment.confession.userId, payment.confessionId);
    return { paid: true };
  }

  private async paystack(path: string, body?: object) {
    if (!env.paystackKey) throw new ServiceUnavailableException('Payments are not set up yet');
    const res = await fetch(`https://api.paystack.co${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${env.paystackKey}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new ServiceUnavailableException('The payment provider did not respond');
    return ((await res.json()) as { data: Record<string, unknown> }).data;
  }
}
