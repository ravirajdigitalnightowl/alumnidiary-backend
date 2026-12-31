import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ArticleCategory,
  ArticleStatus,
  NotificationType,
  Prisma,
  RoleType,
  ScopeType,
  VerificationStatus,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  HierarchyScopeService,
  type HierarchyViewerContext,
} from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { toSlug, withRandomSuffix } from '../../common/utils/slug.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  CreateArticleDto,
  ListArticlesQueryDto,
  ListMyArticlesQueryDto,
  ReviewArticleDto,
  ReviewQueueQueryDto,
  UpdateArticleDto,
} from './dto/article.dto.js';

type ViewerArticleContext = HierarchyViewerContext;

export interface ArticleHydrated {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  content?: string;
  coverImageUrl: string | null;
  category: ArticleCategory;
  tags: string[];
  readingTimeMinutes: number;
  visibilityScope: VisibilityScope;
  status: ArticleStatus;
  isFeatured: boolean;
  rejectionReason: string | null;
  seo: { title: string | null; description: string | null };
  viewCount: number;
  publishedAt: Date | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  author: {
    id: string;
    fullName: string;
    headline: string | null;
    profileImageUrl: string | null;
  };
  organization: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
  } | null;
  targetColleges: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
  }[];
  counts: { likes: number; bookmarks: number };
  isLiked: boolean;
  isBookmarked: boolean;
}

const ARTICLE_INCLUDE = {
  author: {
    select: {
      id: true,
      fullName: true,
      profile: { select: { headline: true, profileImageUrl: true } },
    },
  },
  organization: {
    select: { id: true, name: true, slug: true, logoUrl: true },
  },
  targets: {
    include: {
      college: { select: { id: true, name: true, slug: true, logoUrl: true } },
    },
  },
  _count: { select: { likes: true, bookmarks: true } },
} satisfies Prisma.ArticleInclude;

type ArticleWithRelations = Prisma.ArticleGetPayload<{ include: typeof ARTICLE_INCLUDE }>;

@Injectable()
export class ArticlesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  // ==================== CREATE / UPDATE / DELETE ====================

  async createArticle(dto: CreateArticleDto, actor: AuthUser, ipAddress?: string) {
    let scope = dto.visibilityScope ?? VisibilityScope.GLOBAL;
    const requestedStatus = dto.status ?? ArticleStatus.DRAFT;
    const ctx = await this.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);

    if (dto.isFeatured && !isTopAdmin) {
      throw new ForbiddenException(
        'Only platform Super Admins (or College Admin in single-college mode) can feature articles.',
      );
    }

    let targetCollegeIds = dto.targetCollegeIds;
    if (this.systemConfig.isSingleCollegeMode() && !ctx.isSuperAdmin) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (defaultCollegeId) {
        if (scope === VisibilityScope.GLOBAL && ctx.staffCollegeIds.has(defaultCollegeId)) {
          scope = VisibilityScope.SELECTED_COLLEGES;
          targetCollegeIds = [defaultCollegeId];
        } else if (
          scope === VisibilityScope.SELECTED_COLLEGES &&
          (!targetCollegeIds || targetCollegeIds.length === 0)
        ) {
          targetCollegeIds = [defaultCollegeId];
        }
      }
    }

    const { organizationId, collegeIds } = await this.validateTargeting(
      scope,
      dto.organizationId,
      targetCollegeIds,
      ctx,
    );

    if (
      requestedStatus === ArticleStatus.PUBLISHED &&
      !(await this.canManageFullScope(scope, organizationId, collegeIds, ctx))
    ) {
      throw new ForbiddenException(
        'You do not have publishing authority for this scope. Submit as PENDING_REVIEW instead.',
      );
    }

    const title = dto.title.trim();
    const content = dto.content.trim();
    const excerpt = dto.excerpt?.trim() || null;
    const slug = await this.generateUniqueSlug(title);
    const now = new Date();
    const seo = this.buildSeoDefaults(title, excerpt, content, dto.seoTitle, dto.seoDescription);

    const created = await this.prisma.article.create({
      data: {
        authorId: actor.id,
        organizationId,
        title,
        slug,
        excerpt,
        content,
        coverImageUrl: dto.coverImageUrl ?? null,
        category: dto.category ?? ArticleCategory.GENERAL,
        tags: this.sanitizeTags(dto.tags),
        readingTimeMinutes: this.computeReadingTime(content),
        visibilityScope: scope,
        status: requestedStatus,
        isFeatured: Boolean(dto.isFeatured && isTopAdmin),
        seoTitle: seo.title,
        seoDescription: seo.description,
        ...(requestedStatus === ArticleStatus.PUBLISHED
          ? { publishedAt: now, reviewedById: actor.id, reviewedAt: now }
          : {}),
        ...(collegeIds.length > 0
          ? {
              targets: {
                createMany: {
                  data: collegeIds.map((collegeId) => ({ collegeId })),
                },
              },
            }
          : {}),
      },
      include: ARTICLE_INCLUDE,
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `ARTICLE_CREATED_${requestedStatus}`,
      entityType: 'Article',
      entityId: created.id,
      metadata: { title, slug, visibilityScope: scope, status: requestedStatus },
      ipAddress,
    });

    const [hydrated] = await this.hydrateArticles([created], actor.id, true);
    return hydrated;
  }

  async updateArticle(articleId: string, dto: UpdateArticleDto, actor: AuthUser) {
    const existing = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!existing) {
      throw new NotFoundException('Article not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    const existingCollegeIds = existing.targets.map((t) => t.collegeId);
    const hasAdminAuthority = await this.canManageFullScope(
      existing.visibilityScope,
      existing.organizationId,
      existingCollegeIds,
      ctx,
    );

    if (existing.authorId !== actor.id && !hasAdminAuthority) {
      throw new ForbiddenException('You do not have permission to edit this article.');
    }

    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    if (dto.isFeatured !== undefined && !isTopAdmin) {
      throw new ForbiddenException(
        'Only platform Super Admins (or College Admin in single-college mode) can modify featured status.',
      );
    }

    const nextScope = dto.visibilityScope ?? existing.visibilityScope;
    const needsTargetCheck =
      dto.visibilityScope !== undefined ||
      dto.organizationId !== undefined ||
      dto.targetCollegeIds !== undefined;

    let organizationId = existing.organizationId;
    let collegeIds = existingCollegeIds;
    let replaceTargets = false;

    if (needsTargetCheck) {
      const candidateOrgId =
        dto.organizationId !== undefined
          ? dto.organizationId
          : (existing.organizationId ?? undefined);
      const candidateCollegeIds =
        dto.targetCollegeIds !== undefined ? dto.targetCollegeIds : existingCollegeIds;

      const validated = await this.validateTargeting(
        nextScope,
        candidateOrgId,
        candidateCollegeIds,
        ctx,
      );
      organizationId = validated.organizationId;
      collegeIds = validated.collegeIds;
      replaceTargets = dto.targetCollegeIds !== undefined || dto.visibilityScope !== undefined;
    }

    // Re-queue if a non-admin edits a published article's substance or audience
    const substantiveEdit =
      dto.title !== undefined ||
      dto.content !== undefined ||
      dto.excerpt !== undefined ||
      dto.coverImageUrl !== undefined ||
      needsTargetCheck;

    const forceReReview =
      existing.status === ArticleStatus.PUBLISHED && !hasAdminAuthority && substantiveEdit;

    const nextTitle = dto.title !== undefined ? dto.title.trim() : existing.title;
    const nextContent = dto.content !== undefined ? dto.content.trim() : existing.content;
    const nextExcerpt = dto.excerpt !== undefined ? dto.excerpt?.trim() || null : existing.excerpt;
    const nextSlug =
      dto.title !== undefined && nextTitle !== existing.title
        ? existing.status === ArticleStatus.PUBLISHED
          ? existing.slug // preserve SEO URL once published
          : await this.generateUniqueSlug(nextTitle)
        : existing.slug;

    const seo = this.buildSeoDefaults(
      nextTitle,
      nextExcerpt,
      nextContent,
      dto.seoTitle ?? existing.seoTitle ?? undefined,
      dto.seoDescription ?? existing.seoDescription ?? undefined,
    );

    const updated = await this.prisma.$transaction(async (tx) => {
      if (replaceTargets) {
        await tx.articleTarget.deleteMany({ where: { articleId } });
        if (collegeIds.length > 0) {
          await tx.articleTarget.createMany({
            data: collegeIds.map((collegeId) => ({ articleId, collegeId })),
          });
        }
      }

      return tx.article.update({
        where: { id: articleId },
        data: {
          title: nextTitle,
          slug: nextSlug,
          excerpt: nextExcerpt,
          content: nextContent,
          ...(dto.coverImageUrl !== undefined ? { coverImageUrl: dto.coverImageUrl } : {}),
          ...(dto.category !== undefined ? { category: dto.category } : {}),
          ...(dto.tags !== undefined ? { tags: this.sanitizeTags(dto.tags) } : {}),
          ...(dto.isFeatured !== undefined ? { isFeatured: dto.isFeatured } : {}),
          readingTimeMinutes: this.computeReadingTime(nextContent),
          visibilityScope: nextScope,
          organizationId,
          seoTitle: seo.title,
          seoDescription: seo.description,
          ...(forceReReview
            ? { status: ArticleStatus.PENDING_REVIEW, reviewedById: null, reviewedAt: null }
            : {}),
        },
        include: ARTICLE_INCLUDE,
      });
    });

    const [hydrated] = await this.hydrateArticles([updated], actor.id, true);
    return hydrated;
  }

  async deleteArticle(articleId: string, actor: AuthUser, ipAddress?: string) {
    const existing = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!existing) {
      throw new NotFoundException('Article not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    const hasAdminAuthority = await this.canManageFullScope(
      existing.visibilityScope,
      existing.organizationId,
      existing.targets.map((t) => t.collegeId),
      ctx,
    );

    if (existing.authorId !== actor.id && !hasAdminAuthority) {
      throw new ForbiddenException('You do not have permission to delete this article.');
    }

    await this.prisma.article.delete({ where: { id: articleId } });

    if (existing.authorId !== actor.id) {
      await this.auditService.log({
        actorUserId: actor.id,
        action: 'ARTICLE_DELETED_BY_ADMIN',
        entityType: 'Article',
        entityId: articleId,
        metadata: { title: existing.title, authorId: existing.authorId },
        ipAddress,
      });
    }

    return { deleted: true, id: articleId };
  }

  // ==================== EDITORIAL WORKFLOW ====================

  async submitForReview(articleId: string, actor: AuthUser) {
    const existing = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: ARTICLE_INCLUDE,
    });

    if (!existing) {
      throw new NotFoundException('Article not found.');
    }

    if (existing.authorId !== actor.id) {
      throw new ForbiddenException('Only the article author can submit it for review.');
    }

    if (
      existing.status !== ArticleStatus.DRAFT &&
      existing.status !== ArticleStatus.REJECTED
    ) {
      throw new BadRequestException(
        `Articles with status ${existing.status} cannot be submitted for review.`,
      );
    }

    const updated = await this.prisma.article.update({
      where: { id: articleId },
      data: {
        status: ArticleStatus.PENDING_REVIEW,
        rejectionReason: null,
      },
      include: ARTICLE_INCLUDE,
    });

    const [hydrated] = await this.hydrateArticles([updated], actor.id, true);
    return hydrated;
  }

  async listReviewQueue(query: ReviewQueueQueryDto, actor: AuthUser) {
    const { page, limit, search, status, category } = query;
    const ctx = await this.buildViewerContext(actor);

    const andFilters: Prisma.ArticleWhereInput[] = [
      { status: status ?? ArticleStatus.PENDING_REVIEW },
      ...(category ? [{ category }] : []),
      ...(search
        ? [
            {
              OR: [
                { title: { contains: search.trim(), mode: 'insensitive' as const } },
                { author: { fullName: { contains: search.trim(), mode: 'insensitive' as const } } },
              ],
            },
          ]
        : []),
    ];

    if (!ctx.isSuperAdmin) {
      const scopeOr: Prisma.ArticleWhereInput[] = [];
      if (ctx.adminOrgIds.size > 0) {
        scopeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: { in: [...ctx.adminOrgIds] },
        });
      }
      if (ctx.staffCollegeIds.size > 0) {
        // Only show articles where admin/moderator holds authority over ALL target colleges
        scopeOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: {
            some: {},
            every: { collegeId: { in: [...ctx.staffCollegeIds] } },
          },
        });
      }
      if (await this.hierarchyScope.isSingleCollegeTopAdmin(ctx)) {
        scopeOr.push({ visibilityScope: VisibilityScope.GLOBAL });
      }
      if (scopeOr.length === 0) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      andFilters.push({ OR: scopeOr });
    }

    const where: Prisma.ArticleWhereInput = { AND: andFilters };

    const [rows, total] = await Promise.all([
      this.prisma.article.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'asc' },
        include: ARTICLE_INCLUDE,
      }),
      this.prisma.article.count({ where }),
    ]);

    const items = await this.hydrateArticles(rows, actor.id, false);
    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async reviewArticle(
    articleId: string,
    dto: ReviewArticleDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    const existing = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!existing) {
      throw new NotFoundException('Article not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    const hasAuthority = await this.canManageFullScope(
      existing.visibilityScope,
      existing.organizationId,
      existing.targets.map((t) => t.collegeId),
      ctx,
    );

    if (!hasAuthority) {
      throw new ForbiddenException(
        'You do not have full editorial authority over all target scopes of this article.',
      );
    }

    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    if (dto.isFeatured !== undefined && !isTopAdmin) {
      throw new ForbiddenException(
        'Only platform Super Admins (or College Admin in single-college mode) can feature articles.',
      );
    }

    if (dto.status === ArticleStatus.REJECTED && !dto.rejectionReason?.trim()) {
      throw new BadRequestException('rejectionReason is required when rejecting an article.');
    }

    const now = new Date();
    const updated = await this.prisma.article.update({
      where: { id: articleId },
      data: {
        status: dto.status,
        reviewedById: actor.id,
        reviewedAt: now,
        ...(dto.status === ArticleStatus.PUBLISHED
          ? {
              publishedAt: existing.publishedAt ?? now,
              rejectionReason: null,
              ...(dto.isFeatured !== undefined ? { isFeatured: dto.isFeatured } : {}),
            }
          : {
              rejectionReason: dto.rejectionReason!.trim(),
              isFeatured: false,
            }),
      },
      include: ARTICLE_INCLUDE,
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `ARTICLE_REVIEWED_${dto.status}`,
      entityType: 'Article',
      entityId: articleId,
      metadata: {
        previousStatus: existing.status,
        newStatus: dto.status,
        rejectionReason: dto.rejectionReason ?? null,
      },
      ipAddress,
    });

    if (existing.authorId !== actor.id) {
      void this.notificationsService
        .enqueueInApp({
          userId: existing.authorId,
          type: NotificationType.SYSTEM,
          title:
            dto.status === ArticleStatus.PUBLISHED
              ? 'Your article has been published'
              : 'Your article needs changes',
          body:
            dto.status === ArticleStatus.PUBLISHED
              ? `"${existing.title}" is now live on AlumniDiary.`
              : `"${existing.title}" was rejected: ${dto.rejectionReason!.trim()}`,
          data: { articleId: existing.id, slug: existing.slug, status: dto.status },
        })
        .catch(() => undefined);
    }

    const [hydrated] = await this.hydrateArticles([updated], actor.id, true);
    return hydrated;
  }

  async archiveArticle(articleId: string, actor: AuthUser, ipAddress?: string) {
    const existing = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!existing) {
      throw new NotFoundException('Article not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    const hasAuthority = await this.canManageFullScope(
      existing.visibilityScope,
      existing.organizationId,
      existing.targets.map((t) => t.collegeId),
      ctx,
    );

    if (existing.authorId !== actor.id && !hasAuthority) {
      throw new ForbiddenException('You do not have permission to archive this article.');
    }

    const updated = await this.prisma.article.update({
      where: { id: articleId },
      data: { status: ArticleStatus.ARCHIVED, isFeatured: false },
      include: ARTICLE_INCLUDE,
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: 'ARTICLE_ARCHIVED',
      entityType: 'Article',
      entityId: articleId,
      metadata: { previousStatus: existing.status },
      ipAddress,
    });

    const [hydrated] = await this.hydrateArticles([updated], actor.id, false);
    return hydrated;
  }

  // ==================== DISCOVERY & READING ====================

  async listArticles(query: ListArticlesQueryDto, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('articles', viewer, 'News & Articles');

    const { page, limit, search, category, tag, featured, collegeId, organizationId, authorId } =
      query;
    const ctx = await this.buildViewerContext(viewer);

    const andFilters: Prisma.ArticleWhereInput[] = [
      { status: ArticleStatus.PUBLISHED },
      this.buildVisibilityWhere(ctx),
    ];

    if (category) andFilters.push({ category });
    if (tag) andFilters.push({ tags: { has: tag.trim().toLowerCase().replace(/^#/, '') } });
    if (featured !== undefined) andFilters.push({ isFeatured: featured });
    if (authorId) andFilters.push({ authorId });

    if (organizationId) {
      andFilters.push({
        OR: [
          { organizationId },
          { targets: { some: { college: { organizationId } } } },
        ],
      });
    }

    if (collegeId) {
      const college = await this.prisma.college.findUnique({
        where: { id: collegeId },
        select: { id: true, organizationId: true },
      });
      if (!college) {
        throw new NotFoundException('College not found.');
      }

      const collegeOr: Prisma.ArticleWhereInput[] = [
        { visibilityScope: VisibilityScope.GLOBAL },
        { targets: { some: { collegeId } } },
      ];
      if (college.organizationId) {
        collegeOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: college.organizationId,
        });
      }
      andFilters.push({ OR: collegeOr });
    }

    if (search) {
      const term = search.trim();
      andFilters.push({
        OR: [
          { title: { contains: term, mode: 'insensitive' } },
          { excerpt: { contains: term, mode: 'insensitive' } },
          { content: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.ArticleWhereInput = { AND: andFilters };

    const [rows, total] = await Promise.all([
      this.prisma.article.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ isFeatured: 'desc' }, { publishedAt: 'desc' }],
        include: ARTICLE_INCLUDE,
      }),
      this.prisma.article.count({ where }),
    ]);

    const items = await this.hydrateArticles(rows, viewer?.id ?? null, false);
    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listMyArticles(query: ListMyArticlesQueryDto, actor: AuthUser) {
    const { page, limit, search, status } = query;
    const where: Prisma.ArticleWhereInput = {
      authorId: actor.id,
      ...(status ? { status } : {}),
      ...(search ? { title: { contains: search.trim(), mode: 'insensitive' } } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.article.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: ARTICLE_INCLUDE,
      }),
      this.prisma.article.count({ where }),
    ]);

    const items = await this.hydrateArticles(rows, actor.id, false);
    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getArticleBySlug(slug: string, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('articles', viewer, 'News & Articles');

    const article = await this.prisma.article.findUnique({
      where: { slug: slug.trim().toLowerCase() },
      include: ARTICLE_INCLUDE,
    });

    if (!article) {
      throw new NotFoundException('Article not found.');
    }

    return this.returnReadableArticle(article, viewer);
  }

  async getArticleById(articleId: string, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('articles', viewer, 'News & Articles');

    const article = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: ARTICLE_INCLUDE,
    });

    if (!article) {
      throw new NotFoundException('Article not found.');
    }

    return this.returnReadableArticle(article, viewer);
  }

  // ==================== LIKES & BOOKMARKS ====================

  async toggleLike(articleId: string, actor: AuthUser) {
    const article = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: ARTICLE_INCLUDE,
    });
    if (!article) throw new NotFoundException('Article not found.');

    const ctx = await this.buildViewerContext(actor);
    await this.assertCanViewArticle(article, ctx);

    const existing = await this.prisma.articleLike.findUnique({
      where: { articleId_userId: { articleId, userId: actor.id } },
      select: { id: true },
    });

    if (existing) {
      await this.prisma.articleLike.delete({ where: { id: existing.id } });
      return { liked: false, articleId };
    }

    await this.prisma.articleLike.create({ data: { articleId, userId: actor.id } });
    return { liked: true, articleId };
  }

  async toggleBookmark(articleId: string, actor: AuthUser) {
    const article = await this.prisma.article.findUnique({
      where: { id: articleId },
      include: ARTICLE_INCLUDE,
    });
    if (!article) throw new NotFoundException('Article not found.');

    const ctx = await this.buildViewerContext(actor);
    await this.assertCanViewArticle(article, ctx);

    const existing = await this.prisma.articleBookmark.findUnique({
      where: { articleId_userId: { articleId, userId: actor.id } },
      select: { id: true },
    });

    if (existing) {
      await this.prisma.articleBookmark.delete({ where: { id: existing.id } });
      return { bookmarked: false, articleId };
    }

    await this.prisma.articleBookmark.create({ data: { articleId, userId: actor.id } });
    return { bookmarked: true, articleId };
  }

  async listBookmarks(query: PaginationQueryDto, actor: AuthUser) {
    const { page, limit } = query;
    const ctx = await this.buildViewerContext(actor);

    const where: Prisma.ArticleBookmarkWhereInput = {
      userId: actor.id,
      article: {
        AND: [{ status: ArticleStatus.PUBLISHED }, this.buildVisibilityWhere(ctx)],
      },
    };

    const [rows, total] = await Promise.all([
      this.prisma.articleBookmark.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { article: { include: ARTICLE_INCLUDE } },
      }),
      this.prisma.articleBookmark.count({ where }),
    ]);

    const items = await this.hydrateArticles(
      rows.map((r) => r.article),
      actor.id,
      false,
    );

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ==================== HELPERS ====================

  private async returnReadableArticle(
    article: ArticleWithRelations,
    viewer: AuthUser | null,
  ): Promise<ArticleHydrated> {
    const ctx = await this.buildViewerContext(viewer);
    await this.assertCanViewArticle(article, ctx);

    let nextViewCount = article.viewCount;
    if (article.status === ArticleStatus.PUBLISHED && article.authorId !== viewer?.id) {
      const bumped = await this.prisma.article.update({
        where: { id: article.id },
        data: { viewCount: { increment: 1 } },
        select: { viewCount: true },
      });
      nextViewCount = bumped.viewCount;
    }

    const [hydrated] = await this.hydrateArticles(
      [{ ...article, viewCount: nextViewCount }],
      viewer?.id ?? null,
      true,
    );
    return hydrated;
  }

  private async generateUniqueSlug(title: string): Promise<string> {
    const base = toSlug(title).slice(0, 120);
    const exists = await this.prisma.article.findUnique({
      where: { slug: base },
      select: { id: true },
    });
    if (!exists) return base;
    return withRandomSuffix(base);
  }

  private sanitizeTags(tags?: string[]): string[] {
    if (!tags || tags.length === 0) return [];
    const seen = new Set<string>();
    for (const raw of tags) {
      const clean = raw.trim().toLowerCase().replace(/^#/, '');
      if (clean) seen.add(clean);
    }
    return [...seen].slice(0, 15);
  }

  private computeReadingTime(content: string): number {
    const plain = content.replace(/<[^>]+>/g, ' ').replace(/[#_*`>~[\]()]/g, ' ');
    const words = plain.trim().split(/\s+/).filter(Boolean);
    return Math.max(1, Math.ceil(words.length / 200));
  }

  private buildSeoDefaults(
    title: string,
    excerpt: string | null,
    content: string,
    seoTitle?: string,
    seoDescription?: string,
  ): { title: string; description: string } {
    const plainBody = content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return {
      title: (seoTitle?.trim() || title).slice(0, 70),
      description: (seoDescription?.trim() || excerpt || plainBody).slice(0, 160),
    };
  }

  private async validateTargeting(
    scope: VisibilityScope,
    rawOrgId: string | undefined,
    rawCollegeIds: string[] | undefined,
    ctx: ViewerArticleContext,
  ): Promise<{ organizationId: string | null; collegeIds: string[] }> {
    if (scope === VisibilityScope.GLOBAL) {
      return { organizationId: null, collegeIds: [] };
    }

    if (scope === VisibilityScope.ORGANIZATION) {
      if (!rawOrgId) {
        throw new BadRequestException(
          'organizationId is required when visibilityScope is ORGANIZATION.',
        );
      }
      const org = await this.prisma.organization.findUnique({
        where: { id: rawOrgId },
        select: { id: true },
      });
      if (!org) throw new BadRequestException('Organization not found.');

      const canTarget =
        ctx.isSuperAdmin || ctx.adminOrgIds.has(rawOrgId) || ctx.memberOrgIds.has(rawOrgId);
      if (!canTarget) {
        throw new ForbiddenException('You are not authorized to target this organization.');
      }
      return { organizationId: rawOrgId, collegeIds: [] };
    }

    if (scope === VisibilityScope.SELECTED_COLLEGES) {
      if (!rawCollegeIds || rawCollegeIds.length === 0) {
        throw new BadRequestException(
          'At least one targetCollegeId is required when visibilityScope is SELECTED_COLLEGES.',
        );
      }
      const collegeIds = [...new Set(rawCollegeIds)];
      const found = await this.prisma.college.findMany({
        where: { id: { in: collegeIds } },
        select: { id: true },
      });
      if (found.length !== collegeIds.length) {
        throw new BadRequestException('One or more target colleges do not exist.');
      }

      for (const collegeId of collegeIds) {
        const canTarget =
          ctx.isSuperAdmin ||
          ctx.staffCollegeIds.has(collegeId) ||
          ctx.memberCollegeIds.has(collegeId);
        if (!canTarget) {
          throw new ForbiddenException(`You are not authorized to target college: ${collegeId}`);
        }
      }
      return { organizationId: null, collegeIds };
    }

    throw new BadRequestException(
      'Articles support only GLOBAL, ORGANIZATION, or SELECTED_COLLEGES visibility.',
    );
  }

  private async canManageFullScope(
    scope: VisibilityScope,
    organizationId: string | null,
    collegeIds: string[],
    ctx: ViewerArticleContext,
  ): Promise<boolean> {
    if (ctx.isSuperAdmin) return true;
    if (scope === VisibilityScope.GLOBAL) {
      return this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    }
    if (scope === VisibilityScope.ORGANIZATION) {
      return Boolean(organizationId && ctx.adminOrgIds.has(organizationId));
    }
    if (scope === VisibilityScope.SELECTED_COLLEGES) {
      return collegeIds.length > 0 && collegeIds.every((id) => ctx.staffCollegeIds.has(id));
    }
    return false;
  }

  private buildVisibilityWhere(ctx: ViewerArticleContext): Prisma.ArticleWhereInput {
    if (!ctx.userId) {
      return { visibilityScope: VisibilityScope.GLOBAL };
    }
    if (ctx.isSuperAdmin) {
      return {};
    }

    const orClauses: Prisma.ArticleWhereInput[] = [
      { authorId: ctx.userId },
      { visibilityScope: VisibilityScope.GLOBAL },
    ];

    const orgIds = [...new Set([...ctx.adminOrgIds, ...ctx.memberOrgIds])];
    if (orgIds.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.ORGANIZATION,
        organizationId: { in: orgIds },
      });
    }

    const collegeIds = [...new Set([...ctx.staffCollegeIds, ...ctx.memberCollegeIds])];
    if (collegeIds.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.SELECTED_COLLEGES,
        targets: { some: { collegeId: { in: collegeIds } } },
      });
    }

    return { OR: orClauses };
  }

  private async assertCanViewArticle(article: ArticleWithRelations, ctx: ViewerArticleContext) {
    const isAuthor = Boolean(ctx.userId && article.authorId === ctx.userId);
    const isManager = await this.canManageFullScope(
      article.visibilityScope,
      article.organizationId,
      article.targets.map((t) => t.collegeId),
      ctx,
    );

    if (article.status !== ArticleStatus.PUBLISHED) {
      if (isAuthor || isManager) return;
      throw new NotFoundException('Article not found.');
    }

    if (isAuthor || isManager || article.visibilityScope === VisibilityScope.GLOBAL) {
      return;
    }

    if (article.visibilityScope === VisibilityScope.ORGANIZATION) {
      if (article.organizationId && ctx.memberOrgIds.has(article.organizationId)) return;
      throw new ForbiddenException('This article is restricted to its organization.');
    }

    if (article.visibilityScope === VisibilityScope.SELECTED_COLLEGES) {
      if (article.targets.some((t) => ctx.memberCollegeIds.has(t.collegeId))) return;
      throw new ForbiddenException('This article is restricted to selected colleges.');
    }

    throw new ForbiddenException('You do not have access to this article.');
  }

  private async buildViewerContext(viewer: AuthUser | null): Promise<ViewerArticleContext> {
    return this.hierarchyScope.buildViewerContext(viewer);
  }

  private async hydrateArticles(
    articles: ArticleWithRelations[],
    viewerId: string | null,
    includeContent: boolean,
  ): Promise<ArticleHydrated[]> {
    if (articles.length === 0) return [];

    const articleIds = articles.map((a) => a.id);
    const [likes, bookmarks] = viewerId
      ? await Promise.all([
          this.prisma.articleLike.findMany({
            where: { userId: viewerId, articleId: { in: articleIds } },
            select: { articleId: true },
          }),
          this.prisma.articleBookmark.findMany({
            where: { userId: viewerId, articleId: { in: articleIds } },
            select: { articleId: true },
          }),
        ])
      : [
          [] as { articleId: string }[],
          [] as { articleId: string }[],
        ];

    const likedSet = new Set(likes.map((l) => l.articleId));
    const bookmarkedSet = new Set(bookmarks.map((b) => b.articleId));

    return articles.map((a) => ({
      id: a.id,
      title: a.title,
      slug: a.slug,
      excerpt: a.excerpt,
      ...(includeContent ? { content: a.content } : {}),
      coverImageUrl: a.coverImageUrl,
      category: a.category,
      tags: a.tags,
      readingTimeMinutes: a.readingTimeMinutes,
      visibilityScope: a.visibilityScope,
      status: a.status,
      isFeatured: a.isFeatured,
      rejectionReason: a.rejectionReason,
      seo: { title: a.seoTitle, description: a.seoDescription },
      viewCount: a.viewCount,
      publishedAt: a.publishedAt,
      reviewedAt: a.reviewedAt,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      author: {
        id: a.author.id,
        fullName: a.author.fullName,
        headline: a.author.profile?.headline ?? null,
        profileImageUrl: a.author.profile?.profileImageUrl ?? null,
      },
      organization: a.organization,
      targetColleges: a.targets.map((t) => t.college),
      counts: { likes: a._count.likes, bookmarks: a._count.bookmarks },
      isLiked: viewerId ? likedSet.has(a.id) : false,
      isBookmarked: viewerId ? bookmarkedSet.has(a.id) : false,
    }));
  }
}