import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ensureAlias } from './alias.js';

class TestimonyDto {
  @IsString() @Length(20, 2000) body: string;
  @IsOptional() @IsInt() @Min(1) @Max(5) rating?: number;
}
class ReviewDto {
  @IsIn(['APPROVED', 'REJECTED']) status: 'APPROVED' | 'REJECTED';
}

const Id = () => Param('id', ParseUUIDPipe);

// Reviews and testimonies. Nothing is visible to others until an admin has read it.
@Controller()
export class TestimoniesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotifyService,
  ) {}

  @Get('testimonies')
  async list(@CurrentUser() u: AuthUser) {
    const rows = await this.prisma.testimony.findMany({
      where: { OR: [{ status: 'APPROVED' }, { userId: u.id }] },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { user: { select: { alias: true } }, amens: { where: { userId: u.id } }, _count: { select: { amens: true } } },
    });
    return rows.map((t) => ({
      id: t.id, body: t.body, rating: t.rating, status: t.status, createdAt: t.createdAt, alias: t.user.alias,
      mine: t.userId === u.id, amened: t.amens.length > 0, amens: t._count.amens,
    }));
  }

  @Post('testimonies')
  async create(@CurrentUser() u: AuthUser, @Body() { body, rating }: TestimonyDto) {
    if ((await this.prisma.testimony.count({ where: { userId: u.id, status: 'PENDING' } })) >= 3) {
      throw new BadRequestException('You already have testimonies waiting to be read');
    }
    await ensureAlias(this.prisma, u.id);
    const { id } = await this.prisma.testimony.create({ data: { userId: u.id, body: body.trim(), rating } });
    void this.notify.admins({ category: 'community', title: 'A testimony is waiting for review', url: '/admin' });
    return { id };
  }

  @HttpCode(204)
  @Delete('testimonies/:id')
  async remove(@CurrentUser() u: AuthUser, @Id() id: string) {
    const { count } = await this.prisma.testimony.deleteMany({ where: { id, userId: u.id } });
    if (!count) throw new NotFoundException();
  }

  @HttpCode(204)
  @Post('testimonies/:id/amen')
  async amen(@CurrentUser() u: AuthUser, @Id() id: string) {
    if (!(await this.prisma.testimony.findFirst({ where: { id, status: 'APPROVED' } }))) throw new NotFoundException();
    await this.prisma.amen.createMany({ data: { testimonyId: id, userId: u.id }, skipDuplicates: true });
  }

  @Roles('ADMIN')
  @Get('admin/testimonies')
  pending() {
    return this.prisma.testimony.findMany({
      where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { id: true, body: true, rating: true, createdAt: true },
    });
  }

  @Roles('ADMIN')
  @HttpCode(204)
  @Patch('admin/testimonies/:id')
  async review(@CurrentUser() admin: AuthUser, @Id() id: string, @Body() { status }: ReviewDto) {
    await this.prisma.testimony.update({ where: { id }, data: { status } });
    await this.prisma.auditLog.create({ data: { actorId: admin.id, action: `testimony.${status.toLowerCase()}`, targetId: id } });
  }
}
