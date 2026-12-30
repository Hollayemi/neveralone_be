import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsString, Length } from 'class-validator';
import { CurrentUser, Roles, type AuthUser } from '../auth/decorators.js';
import { ReportDto } from '../conversations/conversations.dto.js';
import { HelpKind } from '../generated/prisma/client.js';
import { HelpService } from './help.service.js';

class HelpDto {
  @IsIn(Object.values(HelpKind)) kind: HelpKind;
}
class HelpMessageDto {
  @IsString() @Length(1, 2000) body: string;
}

const Id = () => Param('id', ParseUUIDPipe);

@Controller()
export class HelpController {
  constructor(private readonly help: HelpService) {}

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('help')
  create(@CurrentUser() u: AuthUser, @Body() { kind }: HelpDto) {
    return this.help.create(u.id, kind);
  }

  @Get('help/mine')
  async mine(@CurrentUser() u: AuthUser) {
    return { request: await this.help.current(u.id), onDuty: (await this.help.onCall()).length };
  }

  @Roles('CONSULTANT')
  @Get('consultant/help')
  queue(@CurrentUser() u: AuthUser) {
    return this.help.queue(u.id);
  }

  @Roles('CONSULTANT')
  @HttpCode(204)
  @Post('consultant/help/:id/accept')
  accept(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.help.accept(u.id, id);
  }

  @Get('help/:id/messages')
  messages(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.help.messages(u.id, id);
  }

  @Post('help/:id/messages')
  send(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { body }: HelpMessageDto) {
    return this.help.send(u.id, id, body);
  }

  @HttpCode(204)
  @Post('help/:id/close')
  close(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.help.close(u.id, id);
  }

  @HttpCode(204)
  @Post('help/:id/report')
  report(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { reason }: ReportDto) {
    return this.help.report(u.id, id, reason);
  }
}
