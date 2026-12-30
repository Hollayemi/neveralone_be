import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { MessageDto, ReportDto } from './conversations.dto.js';
import { ConversationsService } from './conversations.service.js';

const Id = () => Param('id', ParseUUIDPipe);

// A conversation is identified by its assignment.
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.conversations.list(u.id);
  }

  @Get(':id/messages')
  messages(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.conversations.messages(u.id, id);
  }

  @Post(':id/messages')
  send(@CurrentUser() u: AuthUser, @Id() id: string, @Body() dto: MessageDto) {
    return this.conversations.send(u.id, id, dto);
  }

  @HttpCode(204)
  @Post(':id/read')
  read(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.conversations.read(u.id, id);
  }

  @HttpCode(204)
  @Post(':id/close')
  close(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.conversations.close(u.id, id);
  }

  @HttpCode(204)
  @Post(':id/report')
  report(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { reason }: ReportDto) {
    return this.conversations.report(u.id, id, reason);
  }
}
