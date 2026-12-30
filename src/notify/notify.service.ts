import { Injectable, Logger } from '@nestjs/common';
import * as webpush from 'web-push';
import { decrypt } from '../common/crypto.js';
import { RealtimeService } from '../common/realtime.service.js';
import { env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type Category = 'messages' | 'reminders' | 'community' | 'urgent';

export interface Notice {
  category: Category;
  // Appears on lock screens and in inboxes, so it must never say what someone is going through.
  title: string;
  url: string;
}

const QUIET_MS = 10 * 60 * 1000;

if (env.vapidPublicKey && env.vapidPrivateKey) webpush.setVapidDetails(env.vapidSubject, env.vapidPublicKey, env.vapidPrivateKey);

@Injectable()
export class NotifyService {
  private readonly log = new Logger('Notify');

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  // Never throws: a failed alert must not undo the thing it was about.
  async send(userIds: string[], notice: Notice) {
    try {
      await Promise.all([...new Set(userIds)].map((id) => this.one(id, notice)));
    } catch (error) {
      this.log.error(`Could not notify: ${error instanceof Error ? error.name : 'unknown'}`);
    }
  }

  async admins(notice: Notice, includeSafeguarding = false) {
    const users = await this.prisma.user.findMany({
      where: { status: 'ACTIVE', OR: [{ role: 'ADMIN' }, ...(includeSafeguarding ? [{ isSafeguarding: true }] : [])] },
      select: { id: true },
    });
    await this.send(users.map((u) => u.id), notice);
  }

  private async one(userId: string, { category, title, url }: Notice) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { pushSubscriptions: true, consultant: true } });
    if (!user || user.status !== 'ACTIVE') return;
    const wanted = { messages: user.notifyMessages, reminders: user.notifyReminders, community: user.notifyCommunity, urgent: true }[category];
    if (!wanted) return;
    // A busy conversation alerts once, not once per message.
    const recent = await this.prisma.notification.findFirst({
      where: { userId, url, title, readAt: null, createdAt: { gt: new Date(Date.now() - QUIET_MS) } },
    });
    if (recent) return;
    const { id, createdAt } = await this.prisma.notification.create({ data: { userId, title, url } });
    this.realtime.emit([userId], 'notification', { id, title, url, createdAt });

    const sends: Promise<unknown>[] = [];
    if (env.vapidPublicKey) sends.push(...user.pushSubscriptions.map((s) => this.push(s, { title, url }, category === 'urgent')));
    const consultant = user.consultant;
    if (consultant?.status === 'APPROVED' && env.brevoKey && (category === 'messages' || category === 'urgent')) {
      const link = `${env.corsOrigins[0]}${url}`;
      if (consultant.emailAlerts && consultant.notifyEmail && env.brevoSenderEmail) {
        sends.push(this.brevo('/smtp/email', {
          sender: { email: env.brevoSenderEmail, name: env.brevoSenderName },
          to: [{ email: decrypt(consultant.notifyEmail) }],
          subject: title,
          textContent: `${title}\n\nOpen the app to respond: ${link}`,
        }));
      }
      if (consultant.smsAlerts && consultant.notifyPhone && env.brevoSmsSender) {
        sends.push(this.brevo('/transactionalSMS/send', {
          sender: env.brevoSmsSender,
          recipient: decrypt(consultant.notifyPhone).replace(/\D/g, ''),
          content: `${title}. ${link}`,
          type: 'transactional',
        }));
      }
    }
    for (const result of await Promise.allSettled(sends)) {
      if (result.status === 'rejected') this.log.warn(`Alert not delivered: ${(result.reason as Error).message}`);
    }
  }

  private async push(sub: { endpoint: string; p256dh: string; auth: string }, payload: object, urgent: boolean) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        { urgency: urgent ? 'high' : 'normal', TTL: urgent ? 900 : 86_400, timeout: 10_000 },
      );
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      // The browser has dropped this subscription.
      if (status === 404 || status === 410) await this.prisma.pushSubscription.deleteMany({ where: { endpoint: sub.endpoint } });
      else throw new Error(`push ${status ?? 'failed'}`);
    }
  }

  private async brevo(path: string, body: object) {
    const res = await fetch(`${env.brevoUrl}${path}`, {
      method: 'POST',
      headers: { 'api-key': env.brevoKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Brevo ${res.status}`);
  }
}
