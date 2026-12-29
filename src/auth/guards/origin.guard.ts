import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { env } from '../../config/env.js';

// Blocks cross-site browser requests to endpoints that set or read the refresh cookie.
@Injectable()
export class OriginGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const { origin } = ctx.switchToHttp().getRequest().headers;
    return !origin || env.corsOrigins.includes(origin);
  }
}
