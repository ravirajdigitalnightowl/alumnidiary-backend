import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { AuthUser } from '../decorators/current-user.decorator.js';

@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser = AuthUser | null>(
    err: unknown,
    user: TUser,
    info: { name?: string; message?: string } | undefined,
    context: ExecutionContext,
  ): TUser {
    if (user) {
      return user;
    }

    const req = context.switchToHttp().getRequest<{
      headers?: { authorization?: string };
    }>();
    const authHeader = req?.headers?.authorization;
    const hasBearerToken =
      typeof authHeader === 'string' &&
      authHeader.trim().toLowerCase().startsWith('bearer ') &&
      authHeader.trim().length > 7;

    if (hasBearerToken) {
      if (info?.name === 'TokenExpiredError') {
        throw new UnauthorizedException('Access token expired.');
      }
      if (err instanceof UnauthorizedException) {
        throw err;
      }
    }

    return null as TUser;
  }
}
