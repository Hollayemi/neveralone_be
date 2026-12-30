import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { age } from '../common/time.js';
import { Prisma, type Role, type User } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ChangePasswordDto, LoginDto, RecoverDto, RegisterDto } from './dto/auth.dto.js';

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const hashRecovery = (code: string) => sha256(code.replace(/[^0-9a-f]/gi, '').toUpperCase());
const invalid = () => new UnauthorizedException('Invalid credentials');
export const CONSENT_VERSION = '2026-12';
export const underAge = () =>
  new ForbiddenException('Never Alone is for adults aged 18 and over. Please talk to a parent, pastor or another adult you trust. In danger, call emergency services.');
export const consented = () => ({ adultConfirmedAt: new Date(), consentAt: new Date(), consentVersion: CONSENT_VERSION });
const isLocked = (user: User) => !!user.lockedUntil && user.lockedUntil > new Date();

function newRecoveryCode() {
  const code = randomBytes(16).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
  return { code, hash: hashRecovery(code) };
}

@Injectable()
export class AuthService {
  // Verified when an account does not exist, so response time does not reveal it.
  private readonly dummyHash = argon2.hash(randomBytes(32));

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async register({ password, loginName, birthDate }: RegisterDto) {
    if (!(age(birthDate) >= 18)) throw underAge();
    const { user, recoveryCode } = await this.createAccount(password, 'USER', loginName, consented());
    return { ...(await this.createSession(user)), recoveryCode };
  }

  // Also used by admins to create consultant accounts, without signing them in.
  async createAccount(password: string, role: Role = 'USER', loginName?: string, confirmed?: ReturnType<typeof consented>) {
    const passwordHash = await argon2.hash(password);
    const recovery = newRecoveryCode();

    for (let attempt = 0; attempt < 5; attempt++) {
      if (loginName && (await this.prisma.user.findUnique({ where: { loginName } }))) {
        throw new ConflictException('That sign-in name is taken. Pick another.');
      }
      try {
        const publicId = `Hope-${randomInt(100_000, 1_000_000)}`;
        const user = await this.prisma.user.create({ data: { publicId, loginName, passwordHash, recoveryHash: recovery.hash, role, ...confirmed } });
        return { user, recoveryCode: recovery.code };
      } catch (error) {
        const duplicate = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
        if (!duplicate) throw error;
      }
    }
    throw new Error('Could not create the account');
  }

  async login({ loginName, password }: LoginDto) {
    // Only accounts without a chosen name sign in with the anonymous ID, which consultants can see.
    const digits = /^hope-(\d{6})$/.exec(loginName)?.[1];
    const user = digits
      ? await this.prisma.user.findFirst({ where: { publicId: `Hope-${digits}`, loginName: null } })
      : await this.prisma.user.findUnique({ where: { loginName } });
    const matches = await argon2.verify(user?.passwordHash ?? (await this.dummyHash), password);

    if (!user || isLocked(user)) throw invalid();
    if (!matches) {
      await this.recordFailure(user.id);
      throw invalid();
    }
    if (user.status !== 'ACTIVE') throw new ForbiddenException('Account suspended');

    await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    return this.createSession(user);
  }

  async refresh(token: string | undefined) {
    const [id, secret] = token?.split('.') ?? [];
    if (!id || !secret || !/^[0-9a-f-]{36}$/i.test(id)) throw invalid();

    const session = await this.prisma.session.findUnique({ where: { id }, include: { user: true } });
    if (!session || session.expiresAt < new Date() || session.user.status !== 'ACTIVE') throw invalid();

    // Swap the secret only if it is still current. A replayed token ends the session.
    const next = randomBytes(32).toString('base64url');
    const { count } = await this.prisma.session.updateMany({
      where: { id, tokenHash: sha256(secret) },
      data: { tokenHash: sha256(next) },
    });
    if (count === 0) {
      await this.logout(id);
      throw invalid();
    }
    return this.issue(session.user, id, next, session.expiresAt);
  }

  async logout(sessionId: string) {
    await this.prisma.session.deleteMany({ where: { id: sessionId } });
  }

  async logoutAll(userId: string) {
    await this.prisma.session.deleteMany({ where: { userId } });
  }

  async recover({ recoveryCode, password }: RecoverDto) {
    const passwordHash = await argon2.hash(password);
    const recovery = newRecoveryCode();

    const signInName = await this.prisma.$transaction(async (tx) => {
      // Matching on the old code makes it single use, even with concurrent requests.
      const [user] = await tx.user.updateManyAndReturn({
        where: { recoveryHash: hashRecovery(recoveryCode) },
        data: { passwordHash, recoveryHash: recovery.hash, failedLogins: 0, lockedUntil: null },
      });
      if (!user) throw invalid();
      await tx.session.deleteMany({ where: { userId: user.id } });
      return user.loginName ?? user.publicId;
    });
    return { recoveryCode: recovery.code, signInName };
  }

  async changePassword(userId: string, { currentPassword, password }: ChangePasswordDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (isLocked(user)) throw invalid();
    if (!(await argon2.verify(user.passwordHash, currentPassword))) {
      await this.recordFailure(userId);
      throw invalid();
    }
    const passwordHash = await argon2.hash(password);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { passwordHash, failedLogins: 0 } }),
      this.prisma.session.deleteMany({ where: { userId } }),
    ]);
  }

  private async recordFailure(id: string) {
    const { failedLogins } = await this.prisma.user.update({ where: { id }, data: { failedLogins: { increment: 1 } } });
    if (failedLogins >= MAX_FAILURES) {
      const lockedUntil = new Date(Date.now() + LOCK_MS);
      await this.prisma.user.update({ where: { id }, data: { failedLogins: 0, lockedUntil } });
    }
  }

  private async createSession(user: User) {
    const secret = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_MS);
    await this.prisma.session.deleteMany({ where: { userId: user.id, expiresAt: { lt: new Date() } } });
    const session = await this.prisma.session.create({ data: { userId: user.id, tokenHash: sha256(secret), expiresAt } });
    return this.issue(user, session.id, secret, expiresAt);
  }

  private async issue(user: User, sessionId: string, secret: string, expiresAt: Date) {
    return {
      accessToken: await this.jwt.signAsync({ sub: user.id, sid: sessionId }),
      refreshToken: `${sessionId}.${secret}`,
      expiresAt,
      user: { publicId: user.publicId, role: user.role },
    };
  }
}
