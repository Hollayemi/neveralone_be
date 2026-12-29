import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { IsUUID } from 'class-validator';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { ConfessionsService } from '../confessions/confessions.service.js';

class MatchDto {
  @IsUUID() consultantId: string;
}

@Roles('ADMIN')
@Controller('admin/cases')
export class AdminCasesController {
  constructor(private readonly confessions: ConfessionsService) {}

  @Get()
  waiting() {
    return this.confessions.waiting();
  }

  @Post(':id/assign')
  assign(@CurrentUser() admin: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() { consultantId }: MatchDto) {
    return this.confessions.match(admin.id, id, consultantId);
  }
}
