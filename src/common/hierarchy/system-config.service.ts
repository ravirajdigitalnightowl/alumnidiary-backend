import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VerificationStatus } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';

export type AppMode = 'SINGLE_COLLEGE' | 'MULTI_TENANT';

export interface DefaultCollegeSummary {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  coverImageUrl: string | null;
  city: string | null;
  state: string | null;
  verificationStatus: VerificationStatus;
}

export interface PublicSystemConfig {
  appMode: AppMode;
  isSingleCollegeMode: boolean;
  allowCollegeRegistration: boolean;
  requireOrgHierarchy: boolean;
  defaultCollege: DefaultCollegeSummary | null;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CACHE_TTL_MS = 60_000;

@Injectable()
export class SystemConfigService {
  private readonly logger = new Logger(SystemConfigService.name);
  private readonly appMode: AppMode;
  private readonly configuredCollegeId: string | null;
  private readonly configuredCollegeSlug: string | null;

  private cachedCollege: DefaultCollegeSummary | null = null;
  private cacheExpiresAt = 0;

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    const rawMode = (this.configService.get<string>('APP_MODE') ?? 'MULTI_TENANT')
      .trim()
      .toUpperCase();
    this.appMode = rawMode === 'SINGLE_COLLEGE' ? 'SINGLE_COLLEGE' : 'MULTI_TENANT';

    const rawId = this.configService.get<string>('DEFAULT_COLLEGE_ID')?.trim() || null;
    if (rawId && !UUID_REGEX.test(rawId)) {
      this.logger.warn(
        `DEFAULT_COLLEGE_ID "${rawId}" is not a valid UUID; ignoring and falling back to slug/default lookup.`,
      );
      this.configuredCollegeId = null;
    } else {
      this.configuredCollegeId = rawId;
    }

    this.configuredCollegeSlug =
      this.configService.get<string>('DEFAULT_COLLEGE_SLUG')?.trim().toLowerCase() || null;
  }

  getAppMode(): AppMode {
    return this.appMode;
  }

  isSingleCollegeMode(): boolean {
    return this.appMode === 'SINGLE_COLLEGE';
  }

  invalidateCache(): void {
    this.cachedCollege = null;
    this.cacheExpiresAt = 0;
  }

  async getDefaultCollege(): Promise<DefaultCollegeSummary | null> {
    if (!this.isSingleCollegeMode()) {
      return null;
    }

    const now = Date.now();
    if (this.cacheExpiresAt > now) {
      return this.cachedCollege;
    }

    const select = {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
      coverImageUrl: true,
      city: true,
      state: true,
      verificationStatus: true,
    } as const;

    let college: DefaultCollegeSummary | null = null;

    if (this.configuredCollegeId) {
      college = await this.prisma.college.findUnique({
        where: { id: this.configuredCollegeId },
        select,
      });
    }

    if (!college && this.configuredCollegeSlug) {
      college = await this.prisma.college.findUnique({
        where: { slug: this.configuredCollegeSlug },
        select,
      });
    }

    if (!college) {
      college = await this.prisma.college.findFirst({
        where: { verificationStatus: VerificationStatus.APPROVED },
        orderBy: { createdAt: 'asc' },
        select,
      });
    }

    if (!college) {
      college = await this.prisma.college.findFirst({
        orderBy: { createdAt: 'asc' },
        select,
      });
    }

    this.cachedCollege = college;
    this.cacheExpiresAt = now + CACHE_TTL_MS;
    return college;
  }

  async getDefaultCollegeId(): Promise<string | null> {
    const college = await this.getDefaultCollege();
    return college?.id ?? null;
  }

  async getPublicConfig(): Promise<PublicSystemConfig> {
    const isSingle = this.isSingleCollegeMode();
    const defaultCollege = isSingle ? await this.getDefaultCollege() : null;

    return {
      appMode: this.appMode,
      isSingleCollegeMode: isSingle,
      allowCollegeRegistration: !isSingle,
      requireOrgHierarchy: !isSingle,
      defaultCollege,
    };
  }
}
