import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ensureAlias } from '../community/alias.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { RealtimeService } from '../common/realtime.service.js';
import { Prisma, type GroupKind } from '../generated/prisma/client.js';
import { NotifyService } from '../notify/notify.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/decorators.js';

export const MAX_VOICE_BYTES = 1_000_000;
export const MAX_VOICE_SECONDS = 90;
const PER_MINUTE = 20;

// Keeps people from being moved to private contact, which the safety rules forbid.
const CONTACT = /(https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.\w{2,}|(?:\+?\d[\s().-]?){8,}\d|\b(wa\.me|t\.me)\b)/i;

// The first bytes of the formats browsers record. The declared type is not trusted.
function audioType(data: Buffer) {
  if (data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'audio/webm';
  if (data.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (data.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  return undefined;
}

const withSender = { sender: { select: { alias: true, consultant: { select: { displayName: true, status: true } } } } };
type Row = Prisma.GroupMessageGetPayload<{ include: typeof withSender; omit: { audio: true } }>;

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly notify: NotifyService,
  ) {}

  async list(userId: string, search = '') {
    const groups = await this.prisma.group.findMany({
      where: {
        archivedAt: null,
        ...(search && { OR: [{ name: { contains: search, mode: 'insensitive' } }, { description: { contains: search, mode: 'insensitive' } }] }),
      },
      orderBy: { createdAt: 'asc' },
      include: { members: { where: { userId } }, _count: { select: { members: { where: { removedAt: null } } } } },
    });
    return Promise.all(
      groups.map(async (g) => {
        const mine = g.members[0];
        const joined = !!mine && !mine.removedAt;
        const unread = joined
          ? await this.prisma.groupMessage.count({ where: { groupId: g.id, senderId: { not: userId }, deletedAt: null, createdAt: { gt: mine.lastReadAt } } })
          : 0;
        return { id: g.id, name: g.name, description: g.description, kind: g.kind, members: g._count.members, joined, unread };
      }),
    );
  }

  async create(user: AuthUser, input: { name: string; description: string; kind: GroupKind }) {
    if (user.role === 'USER') throw new ForbiddenException('Groups are started by admins and consultants');
    try {
      return await this.prisma.group.create({
        data: { ...input, createdById: user.id, members: { create: { userId: user.id, moderator: true } } },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('A group already has that name');
      throw error;
    }
  }

  // Free for everyone. Someone a moderator removed cannot walk back in.
  async join(userId: string, groupId: string) {
    if (!(await this.prisma.group.findFirst({ where: { id: groupId, archivedAt: null } }))) throw new NotFoundException();
    await ensureAlias(this.prisma, userId);
    const found = await this.prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId } } });
    if (found?.removedAt) throw new ForbiddenException('A moderator removed you from this group');
    if (!found) await this.prisma.groupMember.createMany({ data: { groupId, userId }, skipDuplicates: true });
  }

  async leave(userId: string, groupId: string) {
    await this.prisma.groupMember.deleteMany({ where: { groupId, userId, removedAt: null } });
  }

  async open(user: AuthUser, groupId: string) {
    const { group, moderator } = await this.member(user, groupId);
    const rows = await this.prisma.groupMessage.findMany({
      where: { groupId }, orderBy: { createdAt: 'desc' }, take: 100, include: withSender, omit: { audio: true },
    });
    await this.prisma.groupMember.updateMany({ where: { groupId, userId: user.id }, data: { lastReadAt: new Date() } });
    return {
      id: group.id, name: group.name, description: group.description, kind: group.kind, pinned: group.pinned, moderator,
      messages: rows.reverse().map((m) => ({ ...this.view(m), mine: m.senderId === user.id })),
    };
  }

  async text(user: AuthUser, groupId: string, body: string) {
    const clean = body.trim();
    if (!clean) throw new BadRequestException('Write something first');
    if (CONTACT.test(clean)) throw new BadRequestException('For everyone’s safety, links, emails and phone numbers cannot be shared in groups');
    return this.post(user, groupId, { body: encrypt(clean) });
  }

  async voice(user: AuthUser, groupId: string, data: Buffer, seconds: number) {
    if (!Buffer.isBuffer(data) || !data.length) throw new BadRequestException('No recording received');
    const type = audioType(data);
    if (!type || data.length > MAX_VOICE_BYTES) throw new BadRequestException('That recording cannot be used');
    const sealed = Buffer.from(encrypt(data.toString('base64')), 'base64');
    return this.post(user, groupId, { audio: sealed, audioType: type, audioSeconds: Math.min(Math.max(Math.round(seconds) || 1, 1), MAX_VOICE_SECONDS) });
  }

  async audio(user: AuthUser, groupId: string, messageId: string) {
    await this.member(user, groupId);
    const found = await this.prisma.groupMessage.findFirst({ where: { id: messageId, groupId, deletedAt: null } });
    if (!found?.audio || !found.audioType) throw new NotFoundException();
    return { type: found.audioType, data: Buffer.from(decrypt(Buffer.from(found.audio).toString('base64')), 'base64') };
  }

  async remove(user: AuthUser, groupId: string, messageId: string) {
    const { moderator } = await this.member(user, groupId);
    const { count } = await this.prisma.groupMessage.updateMany({
      where: { id: messageId, groupId, deletedAt: null, ...(!moderator && { senderId: user.id }) },
      data: { deletedAt: new Date() },
    });
    if (!count) throw new NotFoundException();
    this.realtime.emit(await this.memberIds(groupId), 'group:removed', { groupId, id: messageId });
  }

  async removeMember(user: AuthUser, groupId: string, messageId: string) {
    const { moderator } = await this.member(user, groupId);
    if (!moderator) throw new ForbiddenException();
    const found = await this.prisma.groupMessage.findFirst({ where: { id: messageId, groupId } });
    if (!found || found.senderId === user.id) throw new NotFoundException();
    await this.prisma.groupMember.updateMany({ where: { groupId, userId: found.senderId, moderator: false }, data: { removedAt: new Date() } });
    await this.prisma.auditLog.create({ data: { actorId: user.id, action: 'group.member_removed', targetId: groupId } });
  }

  async settings(user: AuthUser, groupId: string, pinned?: string, archived?: boolean) {
    const { moderator } = await this.member(user, groupId);
    if (!moderator) throw new ForbiddenException();
    await this.prisma.group.update({
      where: { id: groupId },
      data: { pinned: pinned === undefined ? undefined : pinned.trim() || null, archivedAt: archived ? new Date() : undefined },
    });
  }

  async report(user: AuthUser, groupId: string, messageId: string, reason: string) {
    await this.member(user, groupId);
    if (!(await this.prisma.groupMessage.findFirst({ where: { id: messageId, groupId } }))) throw new NotFoundException();
    await this.prisma.report.create({ data: { reporterId: user.id, groupMessageId: messageId, reason: encrypt(reason) } });
    await this.notify.admins({ category: 'urgent', title: 'A safety report needs review', url: '/admin/safety' }, true);
  }

  private async post(user: AuthUser, groupId: string, data: { body?: string; audio?: Buffer<ArrayBuffer>; audioType?: string; audioSeconds?: number }) {
    await this.member(user, groupId);
    const recent = await this.prisma.groupMessage.count({ where: { senderId: user.id, createdAt: { gt: new Date(Date.now() - 60_000) } } });
    if (recent >= PER_MINUTE) throw new BadRequestException('Slow down a little and try again shortly');
    await ensureAlias(this.prisma, user.id);
    const saved = await this.prisma.groupMessage.create({ data: { ...data, groupId, senderId: user.id }, include: withSender, omit: { audio: true } });
    const view = this.view(saved);
    const ids = await this.memberIds(groupId);
    this.realtime.emit(ids.filter((id) => id !== user.id), 'group:message', { groupId, ...view, mine: false });
    return { ...view, mine: true };
  }

  // Admins can moderate any group without joining it first.
  private async member(user: AuthUser, groupId: string) {
    const group = await this.prisma.group.findFirst({ where: { id: groupId, archivedAt: null }, include: { members: { where: { userId: user.id } } } });
    if (!group) throw new NotFoundException();
    const found = group.members[0];
    const admin = user.role === 'ADMIN';
    if (!admin && (!found || found.removedAt)) throw new ForbiddenException('Join this group first');
    return { group, moderator: admin || !!found?.moderator };
  }

  private async memberIds(groupId: string) {
    const rows = await this.prisma.groupMember.findMany({ where: { groupId, removedAt: null }, select: { userId: true } });
    return rows.map((m) => m.userId);
  }

  private view(m: Row) {
    const consultant = m.sender.consultant?.status === 'APPROVED' ? m.sender.consultant.displayName : null;
    const gone = !!m.deletedAt;
    return {
      id: m.id,
      name: consultant ?? m.sender.alias ?? 'Member',
      consultant: !!consultant,
      body: gone || !m.body ? null : decrypt(m.body),
      voiceSeconds: gone ? null : m.audioSeconds,
      removed: gone,
      createdAt: m.createdAt,
    };
  }
}
