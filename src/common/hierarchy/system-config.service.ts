// import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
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

export interface PublicVisibilityConfig {
  colleges: boolean;
  jobs: boolean;
  events: boolean;
  articles: boolean;
  feed: boolean;
  directory: boolean;
}

export interface DefaultMediaConfig {
  eventBannerUrl: string | null;
  articleCoverUrl: string | null;
  profileCoverUrl: string | null;
  collegeCoverUrl: string | null;
  collegeLogoUrl: string | null;
  companyLogoUrl: string | null;
  userAvatarUrl: string | null;
}

export interface PlatformSettingsView {
  publicVisibility: PublicVisibilityConfig;
  defaultMedia: DefaultMediaConfig;
  updatedAt: Date | null;
  updatedBy: {
    id: string;
    fullName: string;
    email: string;
  } | null;
}

export interface UpdatePlatformSettingsInput {
  publicColleges?: boolean;
  publicJobs?: boolean;
  publicEvents?: boolean;
  publicArticles?: boolean;
  publicFeed?: boolean;
  publicDirectory?: boolean;
  defaultEventBannerUrl?: string | null;
  defaultArticleCoverUrl?: string | null;
  defaultProfileCoverUrl?: string | null;
  defaultCollegeCoverUrl?: string | null;
  defaultCollegeLogoUrl?: string | null;
  defaultCompanyLogoUrl?: string | null;
  defaultUserAvatarUrl?: string | null;
}

export interface PublicSystemConfig {
  appMode: AppMode;
  isSingleCollegeMode: boolean;
  allowCollegeRegistration: boolean;
  requireOrgHierarchy: boolean;
  defaultCollege: DefaultCollegeSummary | null;
  publicVisibility: PublicVisibilityConfig;
  defaultMedia: DefaultMediaConfig;
}

export const DEFAULT_PUBLIC_VISIBILITY: PublicVisibilityConfig = {
  colleges: true,
  jobs: true,
  events: true,
  articles: true,
  feed: false,
  directory: false,
};

export const DEFAULT_MEDIA_CONFIG: DefaultMediaConfig = {
  eventBannerUrl: null,
  articleCoverUrl: null,
  profileCoverUrl: null,
  collegeCoverUrl: null,
  collegeLogoUrl: null,
  companyLogoUrl: null,
  userAvatarUrl: null,
};

const PLATFORM_SETTINGS_ID = 'default';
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
  private collegeCacheExpiresAt = 0;

  private cachedSettings: PlatformSettingsView | null = null;
  private settingsCacheExpiresAt = 0;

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
    this.collegeCacheExpiresAt = 0;
    this.cachedSettings = null;
    this.settingsCacheExpiresAt = 0;
  }

  async getDefaultCollege(): Promise<DefaultCollegeSummary | null> {
    if (!this.isSingleCollegeMode()) {
      return null;
    }

    const now = Date.now();
    if (this.collegeCacheExpiresAt > now) {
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
    this.collegeCacheExpiresAt = now + CACHE_TTL_MS;
    return college;
  }

  async getDefaultCollegeId(): Promise<string | null> {
    const college = await this.getDefaultCollege();
    return college?.id ?? null;
  }

  async getPlatformSettings(forceRefresh = false): Promise<PlatformSettingsView> {
    const now = Date.now();
    if (!forceRefresh && this.cachedSettings && this.settingsCacheExpiresAt > now) {
      return this.cachedSettings;
    }

    try {
      const row = await this.prisma.platformSetting.findUnique({
        where: { id: PLATFORM_SETTINGS_ID },
        include: {
          updatedBy: {
            select: { id: true, fullName: true, email: true },
          },
        },
      });

      const view: PlatformSettingsView = row
        ? {
            publicVisibility: {
              colleges: row.publicColleges,
              jobs: row.publicJobs,
              events: row.publicEvents,
              articles: row.publicArticles,
              feed: row.publicFeed,
              directory: row.publicDirectory,
            },
            defaultMedia: {
              eventBannerUrl: row.defaultEventBannerUrl,
              articleCoverUrl: row.defaultArticleCoverUrl,
              profileCoverUrl: row.defaultProfileCoverUrl,
              collegeCoverUrl: row.defaultCollegeCoverUrl,
              collegeLogoUrl: row.defaultCollegeLogoUrl,
              companyLogoUrl: row.defaultCompanyLogoUrl,
              userAvatarUrl: row.defaultUserAvatarUrl,
            },
            updatedAt: row.updatedAt,
            updatedBy: row.updatedBy,
          }
        : {
            publicVisibility: { ...DEFAULT_PUBLIC_VISIBILITY },
            defaultMedia: { ...DEFAULT_MEDIA_CONFIG },
            updatedAt: null,
            updatedBy: null,
          };

      this.cachedSettings = view;
      this.settingsCacheExpiresAt = now + CACHE_TTL_MS;
      return view;
    } catch (err) {
      this.logger.warn(
        `Could not read platform_settings (falling back to defaults): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        publicVisibility: { ...DEFAULT_PUBLIC_VISIBILITY },
        defaultMedia: { ...DEFAULT_MEDIA_CONFIG },
        updatedAt: null,
        updatedBy: null,
      };
    }
  }

  async isPublicSectionEnabled(
    section: keyof PublicVisibilityConfig,
  ): Promise<boolean> {
    const settings = await this.getPlatformSettings();
    return Boolean(settings.publicVisibility[section]);
  }

  async assertPublicAccess(
    section: keyof PublicVisibilityConfig,
    viewer: { id: string } | null | undefined,
    label?: string,
  ): Promise<void> {
    // Logged-in users (including pending-verification onboarding) are never blocked by guest toggles
    if (viewer?.id) {
      return;
    }

    const enabled = await this.isPublicSectionEnabled(section);
    if (!enabled) {
      throw new ForbiddenException(
        `Public access to ${label ?? section} is disabled by the administrator. Please sign in to continue.`,
      );
    }
  }

  async updatePlatformSettings(
    input: UpdatePlatformSettingsInput,
    actorUserId: string,
  ): Promise<PlatformSettingsView> {
    const updateData = {
      ...(input.publicColleges !== undefined
        ? { publicColleges: input.publicColleges }
        : {}),
      ...(input.publicJobs !== undefined ? { publicJobs: input.publicJobs } : {}),
      ...(input.publicEvents !== undefined
        ? { publicEvents: input.publicEvents }
        : {}),
      ...(input.publicArticles !== undefined
        ? { publicArticles: input.publicArticles }
        : {}),
      ...(input.publicFeed !== undefined ? { publicFeed: input.publicFeed } : {}),
      ...(input.publicDirectory !== undefined
        ? { publicDirectory: input.publicDirectory }
        : {}),
      ...(input.defaultEventBannerUrl !== undefined
        ? { defaultEventBannerUrl: input.defaultEventBannerUrl }
        : {}),
      ...(input.defaultArticleCoverUrl !== undefined
        ? { defaultArticleCoverUrl: input.defaultArticleCoverUrl }
        : {}),
      ...(input.defaultProfileCoverUrl !== undefined
        ? { defaultProfileCoverUrl: input.defaultProfileCoverUrl }
        : {}),
      ...(input.defaultCollegeCoverUrl !== undefined
        ? { defaultCollegeCoverUrl: input.defaultCollegeCoverUrl }
        : {}),
      ...(input.defaultCollegeLogoUrl !== undefined
        ? { defaultCollegeLogoUrl: input.defaultCollegeLogoUrl }
        : {}),
      ...(input.defaultCompanyLogoUrl !== undefined
        ? { defaultCompanyLogoUrl: input.defaultCompanyLogoUrl }
        : {}),
      ...(input.defaultUserAvatarUrl !== undefined
        ? { defaultUserAvatarUrl: input.defaultUserAvatarUrl }
        : {}),
      updatedById: actorUserId,
    };

    const saved = await this.prisma.platformSetting.upsert({
      where: { id: PLATFORM_SETTINGS_ID },
      update: updateData,
      create: {
        id: PLATFORM_SETTINGS_ID,
        publicColleges: input.publicColleges ?? DEFAULT_PUBLIC_VISIBILITY.colleges,
        publicJobs: input.publicJobs ?? DEFAULT_PUBLIC_VISIBILITY.jobs,
        publicEvents: input.publicEvents ?? DEFAULT_PUBLIC_VISIBILITY.events,
        publicArticles: input.publicArticles ?? DEFAULT_PUBLIC_VISIBILITY.articles,
        publicFeed: input.publicFeed ?? DEFAULT_PUBLIC_VISIBILITY.feed,
        publicDirectory: input.publicDirectory ?? DEFAULT_PUBLIC_VISIBILITY.directory,
        defaultEventBannerUrl: input.defaultEventBannerUrl ?? null,
        defaultArticleCoverUrl: input.defaultArticleCoverUrl ?? null,
        defaultProfileCoverUrl: input.defaultProfileCoverUrl ?? null,
        defaultCollegeCoverUrl: input.defaultCollegeCoverUrl ?? null,
        defaultCollegeLogoUrl: input.defaultCollegeLogoUrl ?? null,
        defaultCompanyLogoUrl: input.defaultCompanyLogoUrl ?? null,
        defaultUserAvatarUrl: input.defaultUserAvatarUrl ?? null,
        updatedById: actorUserId,
      },
      include: {
        updatedBy: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });

    const view: PlatformSettingsView = {
      publicVisibility: {
        colleges: saved.publicColleges,
        jobs: saved.publicJobs,
        events: saved.publicEvents,
        articles: saved.publicArticles,
        feed: saved.publicFeed,
        directory: saved.publicDirectory,
      },
      defaultMedia: {
        eventBannerUrl: saved.defaultEventBannerUrl,
        articleCoverUrl: saved.defaultArticleCoverUrl,
        profileCoverUrl: saved.defaultProfileCoverUrl,
        collegeCoverUrl: saved.defaultCollegeCoverUrl,
        collegeLogoUrl: saved.defaultCollegeLogoUrl,
        companyLogoUrl: saved.defaultCompanyLogoUrl,
        userAvatarUrl: saved.defaultUserAvatarUrl,
      },
      updatedAt: saved.updatedAt,
      updatedBy: saved.updatedBy,
    };

    this.cachedSettings = view;
    this.settingsCacheExpiresAt = Date.now() + CACHE_TTL_MS;
    return view;
  }

  async getPublicConfig(): Promise<PublicSystemConfig> {
    const isSingle = this.isSingleCollegeMode();
    const [defaultCollege, platformSettings] = await Promise.all([
      isSingle ? this.getDefaultCollege() : Promise.resolve(null),
      this.getPlatformSettings(),
    ]);

    return {
      appMode: this.appMode,
      isSingleCollegeMode: isSingle,
      allowCollegeRegistration: !isSingle,
      requireOrgHierarchy: !isSingle,
      defaultCollege,
      publicVisibility: platformSettings.publicVisibility,
      defaultMedia: platformSettings.defaultMedia,
    };
  }
}
