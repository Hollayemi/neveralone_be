import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { AssignDto, CreateConfessionDto } from './confessions.dto.js';
import { ConfessionsService } from './confessions.service.js';

const Id = () => Param('id', ParseUUIDPipe);

@Controller()
export class ConfessionsController {
  constructor(private readonly confessions: ConfessionsService) {}

  @Post('confessions')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateConfessionDto) {
    return this.confessions.create(u.id, dto);
  }

  @Get('confessions/me')
  list(@CurrentUser() u: AuthUser) {
    return this.confessions.list(u.id);
  }

  @Get('confessions/:id')
  get(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.confessions.get(u.id, id);
  }

  @Post('confessions/:id/assign')
  assign(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { consultantId }: AssignDto) {
    return this.confessions.assign(u.id, id, consultantId);
  }

  @HttpCode(204)
  @Post('confessions/:id/withdraw')
  withdraw(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.confessions.withdraw(u.id, id);
  }

  @Roles('CONSULTANT')
  @Get('consultant/assignments')
  cases(@CurrentUser() u: AuthUser) {
    return this.confessions.cases(u.id);
  }

  @Roles('CONSULTANT')
  @Get('consultant/assignments/:id')
  caseBody(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.confessions.caseBody(u.id, id);
  }

  @Roles('CONSULTANT')
  @HttpCode(204)
  @Post('consultant/assignments/:id/accept')
  accept(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.confessions.respond(u.id, id, true);
  }

  @Roles('CONSULTANT')
  @HttpCode(204)
  @Post('consultant/assignments/:id/decline')
  decline(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.confessions.respond(u.id, id, false);
  }
}
