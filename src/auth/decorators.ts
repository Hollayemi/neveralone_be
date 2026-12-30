import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Role } from '../generated/prisma/client.js';

export interface AuthUser {
  id: string;
  sessionId: string;
  publicId: string;
  role: Role;
  safeguarding: boolean;
  confirmed: boolean;
}

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';
export const ALLOW_UNCONFIRMED = 'allowUnconfirmed';
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
// For the few routes someone may use before confirming their age and consent.
export const AllowUnconfirmed = () => SetMetadata(ALLOW_UNCONFIRMED, true);
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user,
);
