import { Body, ConflictException, Controller, Get, Patch, Post } from '@nestjs/common';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ApplyDto, AvailabilityDto } from './consultants.dto.js';

const profile = { id: true, displayName: true, bio: true, expertise: true, languages: true, available: true };

@Controller()
export class ConsultantsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('consultants')
  list() {
    return this.prisma.consultant.findMany({ where: { status: 'APPROVED' }, select: profile });
  }

  @Post('consultants/applications')
  async apply(@CurrentUser() user: AuthUser, @Body() dto: ApplyDto) {
    if (await this.prisma.consultant.findUnique({ where: { userId: user.id } })) {
      throw new ConflictException('You have already applied');
    }
    return this.prisma.consultant.create({ data: { ...dto, userId: user.id }, select: { id: true, status: true } });
  }

  @Roles('CONSULTANT')
  @Patch('consultant/me/availability')
  async availability(@CurrentUser() user: AuthUser, @Body() { available }: AvailabilityDto) {
    await this.prisma.consultant.update({ where: { userId: user.id }, data: { available } });
    return { available };
  }
}
