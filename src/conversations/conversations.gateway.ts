import { ArgumentsHost, Catch, HttpException, Logger, UseFilters, UsePipes, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  BaseWsExceptionFilter, ConnectedSocket, MessageBody, OnGatewayInit, SubscribeMessage,
  WebSocketGateway, WebSocketServer, WsException,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { RealtimeService, type LiveEvent } from '../common/realtime.service.js';
import { env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ConversationDto, SocketMessageDto } from './conversations.dto.js';
import { ConversationsService } from './conversations.service.js';

const EVENTS_PER_MINUTE = 60;

// Sends every failure back through the acknowledgement, without internal details.
@Catch()
class AckErrorFilter extends BaseWsExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const ack = host.getArgByIndex(2);
    const known = error instanceof HttpException || error instanceof WsException;
    if (!known) new Logger('Socket').error(error instanceof Error ? error.name : 'Unknown error');
    if (typeof ack === 'function') ack({ ok: false, error: known ? error.message : 'Something went wrong' });
  }
}

@WebSocketGateway({
  cors: { origin: env.corsOrigins, credentials: true },
  allowRequest: (req, done) => done(null, !req.headers.origin || env.corsOrigins.includes(req.headers.origin)),
  maxHttpBufferSize: 16_000,
})
@UseFilters(AckErrorFilter)
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, exceptionFactory: () => new WsException('Invalid data') }))
export class ConversationsGateway implements OnGatewayInit {
  @WebSocketServer() server: Server;
  // Per process. Move to Redis before running more than one instance.
  private readonly usage = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly conversations: ConversationsService,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  afterInit(server: Server) {
    server.use(async (socket, next) => {
      try {
        const { sid, exp } = await this.jwt.verifyAsync<{ sid: string; exp: number }>(String(socket.handshake.auth.token));
        const userId = await this.activeUser(sid);
        if (!userId) throw new Error();
        socket.data = { userId, sid };
        // Rooms are chosen by the server. Clients cannot join any.
        await socket.join([`user:${userId}`, 'everyone']);
        // The client reconnects with a fresh access token.
        const expiry = setTimeout(() => socket.disconnect(true), exp * 1000 - Date.now());
        socket.on('disconnect', () => clearTimeout(expiry));
        next();
      } catch {
        next(new Error('Unauthorized'));
      }
    });
    this.realtime.events.on('live', (event) => {
      this.deliver(event).catch(() => new Logger('Socket').error('Live delivery failed'));
    });
  }

  @SubscribeMessage('message:send')
  async send(@ConnectedSocket() socket: Socket, @MessageBody() { conversationId, ...dto }: SocketMessageDto) {
    const userId = await this.authorise(socket);
    return { ok: true, message: await this.conversations.send(userId, conversationId, dto) };
  }

  @SubscribeMessage('message:delivered')
  async delivered(@ConnectedSocket() socket: Socket, @MessageBody() { conversationId }: ConversationDto) {
    await this.conversations.delivered(await this.authorise(socket), conversationId);
    return { ok: true };
  }

  @SubscribeMessage('conversation:read')
  async read(@ConnectedSocket() socket: Socket, @MessageBody() { conversationId }: ConversationDto) {
    await this.conversations.read(await this.authorise(socket), conversationId);
    return { ok: true };
  }

  private async activeUser(sid: string) {
    const session = await this.prisma.session.findUnique({ where: { id: sid }, include: { user: true } });
    return session && session.expiresAt > new Date() && session.user.status === 'ACTIVE' && session.user.adultConfirmedAt ? session.userId : null;
  }

  // Checked on every event, so logout and suspension apply to open sockets.
  private async authorise(socket: Socket) {
    const userId = await this.activeUser(socket.data.sid);
    if (!userId) {
      socket.disconnect(true);
      throw new WsException('Unauthorized');
    }
    const now = Date.now();
    const used = this.usage.get(userId);
    if (!used || used.resetAt < now) this.usage.set(userId, { count: 1, resetAt: now + 60_000 });
    else if (++used.count > EVENTS_PER_MINUTE) throw new WsException('Too many requests');
    return userId;
  }

  private async deliver({ to, name, data }: LiveEvent) {
    if (to && !to.length) return;
    for (const socket of await this.server.in(to ? to.map((id) => `user:${id}`) : 'everyone').fetchSockets()) {
      if (await this.activeUser(socket.data.sid)) socket.emit(name, data);
      else socket.disconnect(true);
    }
  }
}
