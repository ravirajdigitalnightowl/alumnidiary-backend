import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AccountStatus } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { AuthUser } from '../../../common/decorators/current-user.decorator.js';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  sid: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        fullName: true,
        accountStatus: true,
        roles: {
          select: {
            role: true,
            scopeType: true,
            scopeId: true,
          },
        },
      },
    });

    if (!user || user.accountStatus === AccountStatus.SUSPENDED || user.accountStatus === AccountStatus.DELETED) {
      throw new UnauthorizedException('Account is inactive or suspended.');
    }

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      roles: user.roles,
    };
  }
}
