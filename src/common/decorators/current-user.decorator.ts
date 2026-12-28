import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { RoleType, ScopeType } from '../../generated/prisma/client.js';

export interface AuthUserRole {
  role: RoleType;
  scopeType: ScopeType;
  scopeId: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  roles: AuthUserRole[];
}

export const CurrentUser = createParamDecorator(
  (data: keyof AuthUser | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest<{ user?: AuthUser }>();
    const user = request.user;
    return data ? user?.[data] : user;
  },
);
