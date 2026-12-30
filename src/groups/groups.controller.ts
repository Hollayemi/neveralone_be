import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsEnum, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { ReportDto } from '../conversations/conversations.dto.js';
import { GroupKind } from '../generated/prisma/client.js';
import { GroupsService } from './groups.service.js';

class GroupDto {
  @IsString() @Length(3, 60) name: string;
  @IsString() @Length(10, 300) description: string;
  @IsEnum(GroupKind) kind: GroupKind;
}
class GroupSettingsDto {
  @IsOptional() @IsString() @MaxLength(1000) pinned?: string;
  @IsOptional() @IsBoolean() archived?: boolean;
}
class TextDto {
  @IsString() @Length(1, 2000) body: string;
}
class SearchQuery {
  @IsOptional() @IsString() @MaxLength(60) q?: string;
}

const Id = () => Param('id', ParseUUIDPipe);
const MessageId = () => Param('messageId', ParseUUIDPipe);

@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  list(@CurrentUser() u: AuthUser, @Query() { q }: SearchQuery) {
    return this.groups.list(u.id, q);
  }

  @Post()
  create(@CurrentUser() u: AuthUser, @Body() dto: GroupDto) {
    return this.groups.create(u, dto);
  }

  @Get(':id')
  open(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.groups.open(u, id);
  }

  @HttpCode(204)
  @Patch(':id')
  settings(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { pinned, archived }: GroupSettingsDto) {
    return this.groups.settings(u, id, pinned, archived);
  }

  @HttpCode(204)
  @Post(':id/join')
  join(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.groups.join(u.id, id);
  }

  @HttpCode(204)
  @Post(':id/leave')
  leave(@CurrentUser() u: AuthUser, @Id() id: string) {
    return this.groups.leave(u.id, id);
  }

  @Post(':id/messages')
  send(@CurrentUser() u: AuthUser, @Id() id: string, @Body() { body }: TextDto) {
    return this.groups.text(u, id, body);
  }

  // The recording is the whole request body, with an audio content type.
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @Post(':id/voice')
  voice(@CurrentUser() u: AuthUser, @Id() id: string, @Req() req: Request, @Query('seconds') seconds: string) {
    return this.groups.voice(u, id, req.body as Buffer, Number(seconds));
  }

  @Get(':id/messages/:messageId/audio')
  async audio(@CurrentUser() u: AuthUser, @Id() id: string, @MessageId() messageId: string, @Res() res: Response) {
    const { type, data } = await this.groups.audio(u, id, messageId);
    res.set({ 'content-type': type, 'cache-control': 'private, no-store' }).send(data);
  }

  @HttpCode(204)
  @Delete(':id/messages/:messageId')
  remove(@CurrentUser() u: AuthUser, @Id() id: string, @MessageId() messageId: string) {
    return this.groups.remove(u, id, messageId);
  }

  @HttpCode(204)
  @Post(':id/messages/:messageId/remove-member')
  removeMember(@CurrentUser() u: AuthUser, @Id() id: string, @MessageId() messageId: string) {
    return this.groups.removeMember(u, id, messageId);
  }

  @HttpCode(204)
  @Post(':id/messages/:messageId/report')
  report(@CurrentUser() u: AuthUser, @Id() id: string, @MessageId() messageId: string, @Body() { reason }: ReportDto) {
    return this.groups.report(u, id, messageId, reason);
  }
}
