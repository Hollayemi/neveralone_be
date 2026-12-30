import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ALLOW_UNCONFIRMED, IS_PUBLIC, ROLES } from '../decorators.js';

// Every route requires a signed-in, active user unless marked @Public().
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    // Socket events are authenticated by their gateway.
    if (ctx.getType() !== 'http') return true;
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const request = ctx.switchToHttp().getRequest();
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    if (type !== 'Bearer' || !token) throw new UnauthorizedException();

    const payload = await this.jwt.verifyAsync<{ sid: string }>(token).catch(() => {
      throw new UnauthorizedException();
    });
    // Checked on each request so logout and suspension apply immediately.
    const session = await this.prisma.session.findUnique({ where: { id: payload.sid }, include: { user: true } });
    if (!session || session.expiresAt < new Date() || session.user.status !== 'ACTIVE') {
      throw new UnauthorizedException();
    }
    const { id, publicId, role, isSafeguarding, adultConfirmedAt } = session.user;
    const confirmed = !!adultConfirmedAt;
    request.user = { id, publicId, role, sessionId: session.id, safeguarding: isSafeguarding, confirmed };
    // Nobody may use the service before confirming they are an adult and consenting.
    if (!confirmed && !this.reflector.getAllAndOverride<boolean>(ALLOW_UNCONFIRMED, targets)) {
      throw new ForbiddenException('Please confirm your age and consent first');
    }

    const roles = this.reflector.getAllAndOverride<string[]>(ROLES, targets);
    if (roles && !roles.includes(role)) throw new ForbiddenException();
    return true;
  }
}
