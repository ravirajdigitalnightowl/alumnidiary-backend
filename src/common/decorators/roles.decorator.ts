import { SetMetadata } from '@nestjs/common';
import { RoleType, ScopeType } from '../../generated/prisma/client.js';

export const ROLES_METADATA_KEY = 'scoped_roles';

export interface RoleRequirement {
  roles: RoleType[];
  scopeType?: ScopeType;
  /** Route param or body field holding orgId / collegeId (default: 'id') */
  scopeParam?: string;
}

export const RequireRoles = (
  roles: RoleType[],
  options?: { scopeType?: ScopeType; scopeParam?: string },
) =>
  SetMetadata(ROLES_METADATA_KEY, {
    roles,
    scopeType: options?.scopeType,
    scopeParam: options?.scopeParam ?? 'id',
  } satisfies RoleRequirement);
