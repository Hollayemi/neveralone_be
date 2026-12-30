import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { PaystackService } from '../payments/paystack.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SiteService } from '../site/site.service.js';

const MINIMUM: Record<string, number> = { NGN: 10_000, USD: 100 };

@Injectable()
export class DonationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paystack: PaystackService,
    private readonly site: SiteService,
  ) {}

  // Gifts are not linked to any account. An email goes to Paystack for the receipt and is not stored.
  async start(currency: string, amount: number, email?: string) {
    if ((await this.site.all()).donationsEnabled !== 'true') throw new BadRequestException('Donations are not open at the moment');
    if (amount < MINIMUM[currency]) throw new BadRequestException('That amount is below the smallest gift we can process');
    const reference = randomUUID();
    await this.prisma.donation.create({ data: { reference, currency, amount } });
    const url = await this.paystack.initialize({
      email: email || `${reference}@${env.paymentEmailDomain}`,
      amount,
      currency,
      reference,
      callback_url: `${env.corsOrigins[0]}/donate?reference=${reference}`,
    });
    return { url };
  }

  async confirm(reference: string) {
    const donation = await this.prisma.donation.findUnique({ where: { reference } });
    if (!donation) throw new NotFoundException();
    if (!donation.paidAt) {
      if (!(await this.paystack.succeeded(donation))) return { paid: false };
      await this.prisma.donation.updateMany({ where: { reference, paidAt: null }, data: { paidAt: new Date() } });
    }
    return { paid: true };
  }

  async summary() {
    const [totals, recent] = await Promise.all([
      this.prisma.donation.groupBy({ by: ['currency'], where: { paidAt: { not: null } }, _sum: { amount: true }, _count: true }),
      this.prisma.donation.findMany({
        where: { paidAt: { not: null } }, orderBy: { paidAt: 'desc' }, take: 50,
        select: { reference: true, currency: true, amount: true, paidAt: true },
      }),
    ]);
    return { totals: totals.map((t) => ({ currency: t.currency, amount: t._sum.amount ?? 0, gifts: t._count })), recent };
  }
}
