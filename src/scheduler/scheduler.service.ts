import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DAY_MS, local } from '../common/time.js';
import { ConfessionsService } from '../confessions/confessions.service.js';
import { HelpService } from '../help/help.service.js';
import { NotifyService } from '../notify/notify.service.js';
import { RENEW_WINDOW_MS } from '../payments/payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const REMINDER = { category: 'reminders' as const, title: 'A quiet moment is waiting', url: '/me/home' };
const PLAN_DEFAULT_HOUR = 18;

// One timer for all background work. Run a single API instance, or move this to a job queue.
@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Scheduler');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly confessions: ConfessionsService,
    private readonly help: HelpService,
    private readonly notify: NotifyService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 30_000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    const jobs: [string, () => Promise<unknown>][] = [
      ['help', () => this.help.sweep()],
      ['offers', () => this.confessions.expireOffers()],
      ['matching', () => this.confessions.matchWaiting()],
      ['reminders', () => this.reminders()],
      ['planReminders', () => this.planReminders()],
      ['renewals', () => this.renewals()],
    ];
    for (const [name, job] of jobs) {
      await job().catch((error: unknown) => this.log.error(`${name} failed: ${error instanceof Error ? error.name : 'unknown'}`));
    }
    this.running = false;
  }

  // The daily minute, at the hour each person picked.
  async reminders() {
    const users = await this.prisma.user.findMany({
      where: { status: 'ACTIVE', notifyReminders: true, reminderHour: { not: null } },
      select: { id: true, timezone: true, reminderHour: true, lastRemindedOn: true },
    });
    for (const u of users) {
      const { day, hour } = local(u.timezone);
      if (hour !== u.reminderHour || u.lastRemindedOn === day) continue;
      await this.prisma.user.update({ where: { id: u.id }, data: { lastRemindedOn: day } });
      await this.notify.send([u.id], REMINDER);
    }
  }

  async planReminders() {
    const plans = await this.prisma.plan.findMany({
      where: { active: true, confession: { status: { notIn: ['WITHDRAWN', 'CLOSED'] }, user: { status: 'ACTIVE', notifyReminders: true } } },
      include: {
        checkIns: { orderBy: { createdAt: 'desc' }, take: 1 },
        confession: { select: { userId: true, user: { select: { timezone: true, reminderHour: true } } } },
      },
    });
    for (const plan of plans) {
      const { timezone, reminderHour } = plan.confession.user;
      if (local(timezone).hour !== (reminderHour ?? PLAN_DEFAULT_HOUR)) continue;
      const last = Math.max(plan.createdAt.getTime(), plan.remindedAt?.getTime() ?? 0, plan.checkIns[0]?.createdAt.getTime() ?? 0);
      // An hour of slack, so a reminder does not drift later each time.
      if (Date.now() - last < plan.everyDays * DAY_MS - 60 * 60 * 1000) continue;
      await this.prisma.plan.update({ where: { id: plan.id }, data: { remindedAt: new Date() } });
      await this.notify.send([plan.confession.userId], REMINDER);
    }
  }

  // Tells people a week before their paid period ends.
  async renewals() {
    const soon = await this.prisma.confession.findMany({
      where: { status: 'ASSIGNED', coveredUntil: { gt: new Date(), lt: new Date(Date.now() + 7 * DAY_MS) } },
    });
    for (const c of soon) {
      if (c.expiryNoticeAt && c.expiryNoticeAt.getTime() > c.coveredUntil!.getTime() - RENEW_WINDOW_MS) continue;
      await this.prisma.confession.update({ where: { id: c.id }, data: { expiryNoticeAt: new Date() } });
      await this.notify.send([c.userId], { category: 'messages', title: 'Please open the app when you have a moment', url: '/me/home' });
    }
  }
}
