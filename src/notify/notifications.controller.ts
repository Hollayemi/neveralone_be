import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { IsString, Length, MaxLength } from 'class-validator';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';

class SubscriptionDto {
  @IsString() @MaxLength(1000) endpoint: string;
  @IsString() @Length(1, 200) p256dh: string;
  @IsString() @Length(1, 100) auth: string;
}
class UnsubscribeDto {
  @IsString() @MaxLength(1000) endpoint: string;
}

// The server posts to these addresses, so only browser push services are accepted.
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

function isPushEndpoint(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && PUSH_HOSTS.some((h) => h.test(url.hostname));
  } catch {
    return false;
  }
}

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() u: AuthUser) {
    const [items, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where: { userId: u.id }, orderBy: { createdAt: 'desc' }, take: 30,
        select: { id: true, title: true, url: true, readAt: true, createdAt: true },
      }),
      this.prisma.notification.count({ where: { userId: u.id, readAt: null } }),
    ]);
    return { items, unread };
  }

  @HttpCode(204)
  @Post('read')
  async read(@CurrentUser() u: AuthUser) {
    await this.prisma.notification.updateMany({ where: { userId: u.id, readAt: null }, data: { readAt: new Date() } });
  }

  // A browser belongs to whoever signed in last, so a shared device stops alerting the previous person.
  @HttpCode(204)
  @Post('subscriptions')
  async subscribe(@CurrentUser() u: AuthUser, @Body() { endpoint, p256dh, auth }: SubscriptionDto) {
    if (!isPushEndpoint(endpoint)) throw new BadRequestException('This browser push service is not supported');
    const data = { userId: u.id, p256dh, auth };
    await this.prisma.pushSubscription.upsert({ where: { endpoint }, create: { endpoint, ...data }, update: data });
  }

  @HttpCode(204)
  @Delete('subscriptions')
  async unsubscribe(@CurrentUser() u: AuthUser, @Body() { endpoint }: UnsubscribeDto) {
    await this.prisma.pushSubscription.deleteMany({ where: { endpoint, userId: u.id } });
  }
}
