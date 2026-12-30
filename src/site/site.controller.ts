import { Body, Controller, Get, Put } from '@nestjs/common';
import { CurrentUser, Public, Roles, type AuthUser } from '../auth/decorators.js';
import { env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SiteService } from './site.service.js';

@Controller()
export class SiteController {
  constructor(
    private readonly site: SiteService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Get('site')
  async read() {
    return { ...(await this.site.publicSettings()), pushKey: env.vapidPublicKey };
  }

  @Roles('ADMIN')
  @Get('admin/site')
  all() {
    return this.site.all();
  }

  @Roles('ADMIN')
  @Put('admin/site')
  async save(@CurrentUser() admin: AuthUser, @Body() values: Record<string, unknown>) {
    const saved = await this.site.save(values);
    await this.prisma.auditLog.create({ data: { actorId: admin.id, action: 'site.updated', targetId: admin.id } });
    return saved;
  }
}
