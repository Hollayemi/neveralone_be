import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service.js';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateConsultantDto, UpdateConsultantDto } from './admin-consultants.dto.js';

@Roles('ADMIN')
@Controller('admin/consultants')
export class AdminConsultantsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  list() {
    return this.prisma.consultant.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { publicId: true } },
        _count: { select: { assignments: { where: { status: 'ACTIVE' } } } },
      },
    });
  }

  // The sign-in details are returned once. Only their hashes are stored.
  @Post()
  @Header('Cache-Control', 'no-store')
  async create(@CurrentUser() admin: AuthUser, @Body() dto: CreateConsultantDto) {
    const password = randomBytes(12).toString('base64url');
    const { user, recoveryCode } = await this.auth.createAccount(password, 'CONSULTANT');
    try {
      const { id } = await this.prisma.consultant.create({ data: { ...dto, userId: user.id, status: 'APPROVED' } });
      await this.audit(admin.id, 'consultant.created', id);
      return { publicId: user.publicId, password, recoveryCode };
    } catch (error) {
      await this.prisma.user.delete({ where: { id: user.id } });
      throw error;
    }
  }

  @Patch(':id')
  async update(@CurrentUser() admin: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateConsultantDto) {
    await this.prisma.$transaction(async (tx) => {
      const suspend = dto.status === 'SUSPENDED';
      const consultant = await tx.consultant.update({ where: { id }, data: { ...dto, ...(suspend && { available: false }) } });
      if (dto.status === 'APPROVED') {
        // An admin keeps the admin role even if they also consult.
        await tx.user.updateMany({ where: { id: consultant.userId, role: 'USER' }, data: { role: 'CONSULTANT' } });
      }
      if (suspend) {
        // Return open cases to their owners so they can choose someone else.
        const live = { consultantId: id, status: { in: ['OFFERED' as const, 'ACTIVE' as const] } };
        await tx.confession.updateMany({
          where: { assignments: { some: live }, status: { in: ['OFFERED', 'ASSIGNED'] } },
          data: { status: 'AWAITING_ASSIGNMENT' },
        });
        await tx.assignment.updateMany({ where: live, data: { status: 'ENDED' } });
      }
      const action = dto.status ? `consultant.${dto.status.toLowerCase()}` : 'consultant.updated';
      await tx.auditLog.create({ data: { actorId: admin.id, action, targetId: id } });
    });
    return { id };
  }

  private audit(actorId: string, action: string, targetId: string) {
    return this.prisma.auditLog.create({ data: { actorId, action, targetId } });
  }
}
