import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AccountStatus,
  ConnectionStatus,
  ModerationStatus,
  NotificationType,
  PostType,
  Prisma,
  VisibilityScope,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  HierarchyScopeService,
  type ApprovedEduScope,
  type HierarchyViewerContext,
} from '../../common/hierarchy/hierarchy-scope.service.js';
import { SystemConfigService } from '../../common/hierarchy/system-config.service.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  CreateCommentDto,
  CreatePostDto,
  FeedQueryDto,
  FeedTab,
  ListReactionsQueryDto,
  ModeratePostDto,
  PostReactionType,
  PostTargetInputDto,
  ReportPostDto,
  UpdatePostDto,
} from './dto/feed.dto.js';

interface ViewerFeedContext extends HierarchyViewerContext {
  connectedIds: string[];
  followingIds: string[];
  blockedIds: string[];
}

const COMMENT_AUTHOR_SELECT = {
  id: true,
  fullName: true,
  profile: { select: { headline: true, profileImageUrl: true } },
} satisfies Prisma.UserSelect;

const POST_INCLUDE = {
  author: {
    select: {
      id: true,
      fullName: true,
      accountStatus: true,
      profile: {
        select: {
          headline: true,
          profileImageUrl: true,
        },
      },
    },
  },
  organization: {
    select: {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
    },
  },
  targets: {
    include: {
      college: {
        select: {
          id: true,
          name: true,
          slug: true,
          logoUrl: true,
          organizationId: true,
        },
      },
      department: {
        select: { id: true, name: true, code: true },
      },
      batch: {
        select: { id: true, graduationYear: true, label: true },
      },
    },
  },
  _count: {
    select: {
      comments: true,
      reactions: true,
      bookmarks: true,
    },
  },
} satisfies Prisma.PostInclude;

type PostWithRelations = Prisma.PostGetPayload<{ include: typeof POST_INCLUDE }>;

@Injectable()
export class FeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly hierarchyScope: HierarchyScopeService,
    private readonly systemConfig: SystemConfigService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ==================== POST CRUD ====================

  async createPost(dto: CreatePostDto, actor: AuthUser) {
    let scope = dto.visibilityScope ?? VisibilityScope.GLOBAL;
    const postType = dto.postType ?? PostType.TEXT;
    const ctx = await this.buildViewerContext(actor);
    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);

    if (dto.isSponsored && !isTopAdmin) {
      throw new ForbiddenException(
        'Only platform Super Admins (or College Admin in single-college mode) can create sponsored posts.',
      );
    }

    let targets = dto.targets;
    const isOfficialType =
      postType === PostType.ANNOUNCEMENT || postType === PostType.EVENT;

    if (this.systemConfig.isSingleCollegeMode() && !ctx.isSuperAdmin) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (defaultCollegeId) {
        if (
          isOfficialType &&
          scope === VisibilityScope.GLOBAL &&
          ctx.staffCollegeIds.has(defaultCollegeId)
        ) {
          scope = VisibilityScope.SELECTED_COLLEGES;
          targets = [{ collegeId: defaultCollegeId }];
        } else if (
          scope === VisibilityScope.SELECTED_COLLEGES &&
          (!targets || targets.length === 0)
        ) {
          targets = [{ collegeId: defaultCollegeId }];
        }
      }
    }

    const { organizationId, dedupedTargets } = await this.validatePostTargeting(
      scope,
      postType,
      dto.organizationId,
      targets,
      ctx,
    );

    let initialModerationStatus: ModerationStatus = ModerationStatus.APPROVED;
    if (
      scope === VisibilityScope.SELECTED_COLLEGES &&
      dedupedTargets.length > 0 &&
      !ctx.isSuperAdmin
    ) {
      const targetCollegeIds = [...new Set(dedupedTargets.map((t) => t.collegeId))];
      const settingsMap = await this.hierarchyScope.getCollegeSettingsMap(targetCollegeIds);
      const needsPreMod = targetCollegeIds.some(
        (cid) =>
          !ctx.staffCollegeIds.has(cid) &&
          Boolean(settingsMap.get(cid)?.requirePreModerationPosts),
      );
      if (needsPreMod) {
        initialModerationStatus = ModerationStatus.PENDING;
      }
    }

    const publishedAt = dto.publishedAt ? new Date(dto.publishedAt) : new Date();

    const created = await this.prisma.post.create({
      data: {
        authorId: actor.id,
        organizationId,
        content: dto.content.trim(),
        postType,
        mediaUrls: dto.mediaUrls ?? [],
        visibilityScope: scope,
        moderationStatus: initialModerationStatus,
        isSponsored: Boolean(dto.isSponsored && isTopAdmin),
        publishedAt,
        ...(dedupedTargets.length > 0
          ? {
              targets: {
                createMany: {
                  data: dedupedTargets.map((t) => ({
                    collegeId: t.collegeId,
                    departmentId: t.departmentId ?? null,
                    batchId: t.batchId ?? null,
                  })),
                },
              },
            }
          : {}),
      },
      include: POST_INCLUDE,
    });

    return this.hydratePosts([created], actor.id).then((res) => res[0]);
  }

  async getFeed(query: FeedQueryDto, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('feed', viewer, 'Community Feed');

    const { page, limit, search, postType, collegeId, authorId } = query;
    const tab = query.tab ?? FeedTab.ALL;

    if (
      !viewer &&
      (tab === FeedTab.MY_NETWORK || tab === FeedTab.MY_COLLEGE || tab === FeedTab.FOLLOWING)
    ) {
      throw new UnauthorizedException('Please log in to view this feed tab.');
    }

    const ctx = await this.buildViewerContext(viewer);

    let effectiveCollegeId = collegeId;
    if (!effectiveCollegeId && tab === FeedTab.MY_COLLEGE && this.systemConfig.isSingleCollegeMode()) {
      const defaultCollegeId = await this.systemConfig.getDefaultCollegeId();
      if (
        defaultCollegeId &&
        (ctx.isSuperAdmin ||
          ctx.staffCollegeIds.has(defaultCollegeId) ||
          ctx.approvedEduRecords.some((r) => r.collegeId === defaultCollegeId))
      ) {
        effectiveCollegeId = defaultCollegeId;
      }
    }

    if (effectiveCollegeId && tab === FeedTab.MY_COLLEGE) {
      const canAccessCollege =
        ctx.isSuperAdmin ||
        ctx.staffCollegeIds.has(effectiveCollegeId) ||
        ctx.approvedEduRecords.some((r) => r.collegeId === effectiveCollegeId);

      if (!canAccessCollege) {
        throw new ForbiddenException('You do not have access to this college feed.');
      }
    }

    const visibilityWhere = this.buildVisibilityWhere(ctx);
    const andFilters: Prisma.PostWhereInput[] = [
      visibilityWhere,
      { author: { accountStatus: AccountStatus.ACTIVE } },
      { publishedAt: { lte: new Date() } },
      {
        moderationStatus: ctx.isSuperAdmin
          ? { in: [ModerationStatus.APPROVED, ModerationStatus.FLAGGED, ModerationStatus.PENDING] }
          : { in: [ModerationStatus.APPROVED, ModerationStatus.FLAGGED] },
      },
    ];

    if (ctx.blockedIds.length > 0) {
      andFilters.push({ authorId: { notIn: ctx.blockedIds } });
    }

    if (postType) {
      andFilters.push({ postType });
    }

    if (authorId) {
      if (ctx.blockedIds.includes(authorId)) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      andFilters.push({ authorId });
    }

    if (search) {
      andFilters.push({
        content: { contains: search.trim(), mode: 'insensitive' },
      });
    }

    if (tab === FeedTab.MY_NETWORK && ctx.userId) {
      const networkIds = [...new Set([ctx.userId, ...ctx.connectedIds, ...ctx.followingIds])];
      andFilters.push({ authorId: { in: networkIds } });
    } else if (tab === FeedTab.FOLLOWING && ctx.userId) {
      if (ctx.followingIds.length === 0) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      andFilters.push({ authorId: { in: ctx.followingIds } });
    } else if (tab === FeedTab.MY_COLLEGE) {
      const collegeScopeFilter = await this.buildMyCollegeOnlyFilter(ctx, effectiveCollegeId);
      if (!collegeScopeFilter) {
        return { items: [], meta: { total: 0, page, limit, totalPages: 0 } };
      }
      andFilters.push(collegeScopeFilter);
    } else if (tab === FeedTab.TRENDING) {
      const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
      andFilters.push({ publishedAt: { gte: fourteenDaysAgo } });
    }

    const where: Prisma.PostWhereInput = { AND: andFilters };

    const orderBy: Prisma.PostOrderByWithRelationInput[] =
      tab === FeedTab.TRENDING
        ? [
            { reactions: { _count: 'desc' } },
            { comments: { _count: 'desc' } },
            { publishedAt: 'desc' },
          ]
        : [{ publishedAt: 'desc' }];

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: POST_INCLUDE,
      }),
      this.prisma.post.count({ where }),
    ]);

    const items = await this.hydratePosts(posts, viewer?.id ?? null);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getPostById(postId: string, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('feed', viewer, 'Community Feed');

    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });

    if (!post || post.author.accountStatus !== AccountStatus.ACTIVE) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewPost(post, ctx);

    const [hydrated] = await this.hydratePosts([post], viewer?.id ?? null);
    return hydrated;
  }

  async updatePost(postId: string, dto: UpdatePostDto, actor: AuthUser) {
    const existing = await this.prisma.post.findUnique({
      where: { id: postId },
      include: { targets: true },
    });

    if (!existing || existing.moderationStatus === ModerationStatus.REMOVED) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    if (existing.authorId !== actor.id && !ctx.isSuperAdmin) {
      throw new ForbiddenException('You can only edit your own posts.');
    }

    const isTopAdmin = await this.hierarchyScope.isSingleCollegeTopAdmin(ctx);
    if (dto.isSponsored !== undefined && !isTopAdmin) {
      throw new ForbiddenException(
        'Only platform Super Admins (or College Admin in single-college mode) can modify sponsored status.',
      );
    }

    const nextScope = dto.visibilityScope ?? existing.visibilityScope;
    const nextPostType = dto.postType ?? existing.postType;

    const needsTargetValidation =
      dto.visibilityScope !== undefined ||
      dto.organizationId !== undefined ||
      dto.targets !== undefined ||
      dto.postType !== undefined;

    let organizationId: string | null = existing.organizationId;
    let replaceTargets = false;
    let dedupedTargets: PostTargetInputDto[] = [];

    if (needsTargetValidation) {
      const candidateOrgId =
        dto.organizationId !== undefined ? dto.organizationId : (existing.organizationId ?? undefined);
      const candidateTargets =
        dto.targets !== undefined
          ? dto.targets
          : existing.targets.map((t) => ({
              collegeId: t.collegeId,
              departmentId: t.departmentId ?? undefined,
              batchId: t.batchId ?? undefined,
            }));

      const validated = await this.validatePostTargeting(
        nextScope,
        nextPostType,
        candidateOrgId,
        candidateTargets,
        ctx,
      );

      organizationId = validated.organizationId;
      dedupedTargets = validated.dedupedTargets;
      replaceTargets = dto.targets !== undefined || dto.visibilityScope !== undefined;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (replaceTargets) {
        await tx.postTarget.deleteMany({ where: { postId } });
        if (dedupedTargets.length > 0) {
          await tx.postTarget.createMany({
            data: dedupedTargets.map((t) => ({
              postId,
              collegeId: t.collegeId,
              departmentId: t.departmentId ?? null,
              batchId: t.batchId ?? null,
            })),
          });
        }
      }

      return tx.post.update({
        where: { id: postId },
        data: {
          ...(dto.content !== undefined ? { content: dto.content.trim() } : {}),
          ...(dto.postType !== undefined ? { postType: dto.postType } : {}),
          ...(dto.mediaUrls !== undefined ? { mediaUrls: dto.mediaUrls } : {}),
          ...(dto.visibilityScope !== undefined ? { visibilityScope: dto.visibilityScope } : {}),
          ...(dto.isSponsored !== undefined ? { isSponsored: dto.isSponsored } : {}),
          organizationId,
        },
        include: POST_INCLUDE,
      });
    });

    const [hydrated] = await this.hydratePosts([updated], actor.id);
    return hydrated;
  }

  async deletePost(postId: string, actor: AuthUser, ipAddress?: string) {
    const existing = await this.prisma.post.findUnique({
      where: { id: postId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!existing) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    const canDelete =
      existing.authorId === actor.id ||
      this.hasModerationAuthority(existing, ctx);

    if (!canDelete) {
      throw new ForbiddenException('You do not have permission to delete this post.');
    }

    await this.prisma.post.delete({ where: { id: postId } });

    if (existing.authorId !== actor.id) {
      await this.auditService.log({
        actorUserId: actor.id,
        action: 'POST_DELETED_BY_ADMIN',
        entityType: 'Post',
        entityId: postId,
        metadata: { authorId: existing.authorId, visibilityScope: existing.visibilityScope },
        ipAddress,
      });
    }

    return { deleted: true, id: postId };
  }

  // ==================== COMMENTS & PAGINATED NESTED REPLIES ====================

  async listComments(postId: string, query: PaginationQueryDto, viewer: AuthUser | null) {
    await this.systemConfig.assertPublicAccess('feed', viewer, 'Community Feed');

    const { page, limit } = query;
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewPost(post, ctx);

    const activeAuthorWhere: Prisma.PostCommentWhereInput = {
      author: { accountStatus: AccountStatus.ACTIVE },
      ...(ctx.blockedIds.length > 0 ? { authorId: { notIn: ctx.blockedIds } } : {}),
    };

    const where: Prisma.PostCommentWhereInput = {
      postId,
      parentId: null,
      ...activeAuthorWhere,
    };

    const [rows, total] = await Promise.all([
      this.prisma.postComment.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          author: { select: COMMENT_AUTHOR_SELECT },
          replies: {
            where: activeAuthorWhere,
            take: 2,
            orderBy: { createdAt: 'asc' },
            include: {
              author: { select: COMMENT_AUTHOR_SELECT },
            },
          },
        },
      }),
      this.prisma.postComment.count({ where }),
    ]);

    const parentIds = rows.map((r) => r.id);
    const previewReplyIds = rows.flatMap((r) => r.replies.map((rep) => rep.id));
    const countTargetIds = [...parentIds, ...previewReplyIds];

    const [replyCountMap, reactionSummaryMap] = await Promise.all([
      this.getReplyCountMap(postId, countTargetIds, ctx.blockedIds),
      this.getCommentReactionMap(countTargetIds, viewer?.id ?? null),
    ]);

    const items = rows.map((comment) => {
      const replyCount = replyCountMap.get(comment.id) ?? 0;
      const commentRx = reactionSummaryMap.get(comment.id) ?? {
        reactionCount: 0,
        reactionBreakdown: {},
        myReaction: null,
      };
      const replies = comment.replies.map((rep) => {
        const nestedCount = replyCountMap.get(rep.id) ?? 0;
        const repRx = reactionSummaryMap.get(rep.id) ?? {
          reactionCount: 0,
          reactionBreakdown: {},
          myReaction: null,
        };
        return {
          ...rep,
          author: this.flattenCommentAuthor(rep.author),
          replyCount: nestedCount,
          hasMoreReplies: nestedCount > 0,
          ...repRx,
          replies: [],
        };
      });

      return {
        ...comment,
        author: this.flattenCommentAuthor(comment.author),
        replyCount,
        hasMoreReplies: replyCount > replies.length,
        ...commentRx,
        replies,
      };
    });

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listCommentReplies(
    postId: string,
    commentId: string,
    query: PaginationQueryDto,
    viewer: AuthUser | null,
  ) {
    await this.systemConfig.assertPublicAccess('feed', viewer, 'Community Feed');

    const { page, limit } = query;
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewPost(post, ctx);

    const parent = await this.prisma.postComment.findFirst({
      where: { id: commentId, postId },
      select: { id: true },
    });
    if (!parent) {
      throw new NotFoundException('Parent comment not found on this post.');
    }

    const where: Prisma.PostCommentWhereInput = {
      postId,
      parentId: commentId,
      author: { accountStatus: AccountStatus.ACTIVE },
      ...(ctx.blockedIds.length > 0 ? { authorId: { notIn: ctx.blockedIds } } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.postComment.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'asc' },
        include: {
          author: { select: COMMENT_AUTHOR_SELECT },
        },
      }),
      this.prisma.postComment.count({ where }),
    ]);

    const replyIds = rows.map((r) => r.id);
    const [replyCountMap, reactionSummaryMap] = await Promise.all([
      this.getReplyCountMap(postId, replyIds, ctx.blockedIds),
      this.getCommentReactionMap(replyIds, viewer?.id ?? null),
    ]);

    const items = rows.map((rep) => {
      const nestedCount = replyCountMap.get(rep.id) ?? 0;
      const repRx = reactionSummaryMap.get(rep.id) ?? {
        reactionCount: 0,
        reactionBreakdown: {},
        myReaction: null,
      };
      return {
        ...rep,
        author: this.flattenCommentAuthor(rep.author),
        replyCount: nestedCount,
        hasMoreReplies: nestedCount > 0,
        ...repRx,
        replies: [],
      };
    });

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async addComment(postId: string, dto: CreateCommentDto, actor: AuthUser) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    this.assertCanViewPost(post, ctx);

    let parentAuthorId: string | null = null;
    if (dto.parentId) {
      const parent = await this.prisma.postComment.findFirst({
        where: { id: dto.parentId, postId },
        select: { id: true, authorId: true },
      });
      if (!parent) {
        throw new BadRequestException('Parent comment not found on this post.');
      }
      if (ctx.blockedIds.includes(parent.authorId)) {
        throw new ForbiddenException('Cannot reply to this comment.');
      }
      parentAuthorId = parent.authorId;
    }

    const trimmedContent = dto.content.trim();
    const created = await this.prisma.postComment.create({
      data: {
        postId,
        authorId: actor.id,
        parentId: dto.parentId ?? null,
        content: trimmedContent,
      },
      include: {
        author: { select: COMMENT_AUTHOR_SELECT },
      },
    });

    const snippet =
      trimmedContent.length > 100
        ? `${trimmedContent.slice(0, 100)}…`
        : trimmedContent;

    if (parentAuthorId && parentAuthorId !== actor.id) {
      void this.notificationsService
        .enqueueInApp({
          userId: parentAuthorId,
          type: NotificationType.SYSTEM,
          title: 'New reply to your comment',
          body: `${actor.fullName} replied: "${snippet}"`,
          data: {
            kind: 'COMMENT_REPLY',
            postId,
            commentId: created.id,
            parentId: dto.parentId,
            actorId: actor.id,
          },
        })
        .catch(() => undefined);
    }

    if (post.authorId !== actor.id && post.authorId !== parentAuthorId) {
      void this.notificationsService
        .enqueueInApp({
          userId: post.authorId,
          type: NotificationType.SYSTEM,
          title: 'New comment on your post',
          body: `${actor.fullName} commented: "${snippet}"`,
          data: {
            kind: 'POST_COMMENT',
            postId,
            commentId: created.id,
            actorId: actor.id,
          },
        })
        .catch(() => undefined);
    }

    return {
      ...created,
      author: this.flattenCommentAuthor(created.author),
      replyCount: 0,
      hasMoreReplies: false,
      reactionCount: 0,
      reactionBreakdown: {},
      myReaction: null,
      replies: [],
    };
  }

  async deleteComment(commentId: string, actor: AuthUser) {
    const comment = await this.prisma.postComment.findUnique({
      where: { id: commentId },
      include: {
        post: {
          select: {
            authorId: true,
            organizationId: true,
            visibilityScope: true,
            targets: { select: { collegeId: true } },
          },
        },
      },
    });

    if (!comment) {
      throw new NotFoundException('Comment not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    const canDelete =
      comment.authorId === actor.id ||
      comment.post.authorId === actor.id ||
      this.hasModerationAuthority(comment.post, ctx);

    if (!canDelete) {
      throw new ForbiddenException('You do not have permission to delete this comment.');
    }

    await this.prisma.postComment.delete({ where: { id: commentId } });
    return { deleted: true, id: commentId };
  }

  // ==================== REACTIONS ====================

  async listPostReactions(
    postId: string,
    query: ListReactionsQueryDto,
    viewer: AuthUser | null,
  ) {
    await this.systemConfig.assertPublicAccess('feed', viewer, 'Community Feed');

    const { page, limit, type } = query;
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });
    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewPost(post, ctx);

    const baseWhere: Prisma.PostReactionWhereInput = {
      postId,
      user: { accountStatus: AccountStatus.ACTIVE },
      ...(ctx.blockedIds.length > 0 ? { userId: { notIn: ctx.blockedIds } } : {}),
    };

    const filteredWhere: Prisma.PostReactionWhereInput = {
      ...baseWhere,
      ...(type ? { type } : {}),
    };

    const [rows, total, grouped] = await Promise.all([
      this.prisma.postReaction.findMany({
        where: filteredWhere,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: COMMENT_AUTHOR_SELECT },
        },
      }),
      this.prisma.postReaction.count({ where: filteredWhere }),
      this.prisma.postReaction.groupBy({
        by: ['type'],
        where: baseWhere,
        _count: { _all: true },
      }),
    ]);

    const breakdown: Record<string, number> = {};
    let totalAll = 0;
    for (const g of grouped) {
      breakdown[g.type] = g._count._all;
      totalAll += g._count._all;
    }

    return {
      items: rows.map((r) => ({
        id: r.id,
        type: r.type,
        createdAt: r.createdAt,
        user: this.flattenCommentAuthor(r.user),
      })),
      breakdown,
      totalAll,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async listCommentReactions(
    commentId: string,
    query: ListReactionsQueryDto,
    viewer: AuthUser | null,
  ) {
    await this.systemConfig.assertPublicAccess('feed', viewer, 'Community Feed');

    const { page, limit, type } = query;
    const comment = await this.prisma.postComment.findUnique({
      where: { id: commentId },
      include: { post: { include: POST_INCLUDE } },
    });
    if (!comment) {
      throw new NotFoundException('Comment not found.');
    }

    const ctx = await this.buildViewerContext(viewer);
    this.assertCanViewPost(comment.post, ctx);

    const baseWhere: Prisma.PostCommentReactionWhereInput = {
      commentId,
      user: { accountStatus: AccountStatus.ACTIVE },
      ...(ctx.blockedIds.length > 0 ? { userId: { notIn: ctx.blockedIds } } : {}),
    };

    const filteredWhere: Prisma.PostCommentReactionWhereInput = {
      ...baseWhere,
      ...(type ? { type } : {}),
    };

    const [rows, total, grouped] = await Promise.all([
      this.prisma.postCommentReaction.findMany({
        where: filteredWhere,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: COMMENT_AUTHOR_SELECT },
        },
      }),
      this.prisma.postCommentReaction.count({ where: filteredWhere }),
      this.prisma.postCommentReaction.groupBy({
        by: ['type'],
        where: baseWhere,
        _count: { _all: true },
      }),
    ]);

    const breakdown: Record<string, number> = {};
    let totalAll = 0;
    for (const g of grouped) {
      breakdown[g.type] = g._count._all;
      totalAll += g._count._all;
    }

    return {
      items: rows.map((r) => ({
        id: r.id,
        type: r.type,
        createdAt: r.createdAt,
        user: this.flattenCommentAuthor(r.user),
      })),
      breakdown,
      totalAll,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async toggleReaction(postId: string, type: PostReactionType, actor: AuthUser) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    this.assertCanViewPost(post, ctx);

    const existing = await this.prisma.postReaction.findUnique({
      where: { postId_userId: { postId, userId: actor.id } },
    });

    if (!existing) {
      await this.prisma.postReaction.create({
        data: { postId, userId: actor.id, type },
      });

      if (post.authorId !== actor.id) {
        void this.notificationsService
          .enqueueInApp(
            {
              userId: post.authorId,
              type: NotificationType.SYSTEM,
              title: 'New reaction on your post',
              body: `${actor.fullName} reacted to your post.`,
              data: {
                kind: 'POST_REACTION',
                postId,
                reactionType: type,
                actorId: actor.id,
              },
            },
            `post-rx:${postId}:${actor.id}`,
          )
          .catch(() => undefined);
      }

      return { reacted: true, type };
    }

    if (existing.type === type) {
      await this.prisma.postReaction.delete({
        where: { postId_userId: { postId, userId: actor.id } },
      });
      return { reacted: false, type: null };
    }

    await this.prisma.postReaction.update({
      where: { postId_userId: { postId, userId: actor.id } },
      data: { type },
    });
    return { reacted: true, type };
  }

  async removeReaction(postId: string, actor: AuthUser) {
    await this.prisma.postReaction.deleteMany({
      where: { postId, userId: actor.id },
    });
    return { reacted: false, type: null };
  }

  async toggleCommentReaction(
    commentId: string,
    type: PostReactionType,
    actor: AuthUser,
  ) {
    const comment = await this.prisma.postComment.findUnique({
      where: { id: commentId },
      include: { post: { include: POST_INCLUDE } },
    });

    if (!comment) {
      throw new NotFoundException('Comment not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    this.assertCanViewPost(comment.post, ctx);
    if (ctx.blockedIds.includes(comment.authorId)) {
      throw new ForbiddenException('You cannot react to this comment.');
    }

    const existing = await this.prisma.postCommentReaction.findUnique({
      where: { commentId_userId: { commentId, userId: actor.id } },
    });

    if (!existing) {
      await this.prisma.postCommentReaction.create({
        data: { commentId, userId: actor.id, type },
      });

      if (comment.authorId !== actor.id) {
        void this.notificationsService
          .enqueueInApp(
            {
              userId: comment.authorId,
              type: NotificationType.SYSTEM,
              title: 'New reaction on your comment',
              body: `${actor.fullName} reacted to your comment.`,
              data: {
                kind: 'COMMENT_REACTION',
                postId: comment.postId,
                commentId,
                reactionType: type,
                actorId: actor.id,
              },
            },
            `comment-rx:${commentId}:${actor.id}`,
          )
          .catch(() => undefined);
      }

      return { reacted: true, type };
    }

    if (existing.type === type) {
      await this.prisma.postCommentReaction.delete({
        where: { commentId_userId: { commentId, userId: actor.id } },
      });
      return { reacted: false, type: null };
    }

    await this.prisma.postCommentReaction.update({
      where: { commentId_userId: { commentId, userId: actor.id } },
      data: { type },
    });
    return { reacted: true, type };
  }

  async removeCommentReaction(commentId: string, actor: AuthUser) {
    await this.prisma.postCommentReaction.deleteMany({
      where: { commentId, userId: actor.id },
    });
    return { reacted: false, type: null };
  }

  // ==================== BOOKMARKS ====================

  async toggleBookmark(postId: string, actor: AuthUser) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    this.assertCanViewPost(post, ctx);

    const existing = await this.prisma.postBookmark.findUnique({
      where: { postId_userId: { postId, userId: actor.id } },
      select: { id: true },
    });

    if (existing) {
      await this.prisma.postBookmark.delete({
        where: { postId_userId: { postId, userId: actor.id } },
      });
      return { bookmarked: false, postId };
    }

    await this.prisma.postBookmark.create({
      data: { postId, userId: actor.id },
    });
    return { bookmarked: true, postId };
  }

  async listBookmarks(query: PaginationQueryDto, actor: AuthUser) {
    const { page, limit } = query;
    const ctx = await this.buildViewerContext(actor);

    const where: Prisma.PostBookmarkWhereInput = {
      userId: actor.id,
      post: {
        AND: [
          this.buildVisibilityWhere(ctx),
          { author: { accountStatus: AccountStatus.ACTIVE } },
          { moderationStatus: { in: [ModerationStatus.APPROVED, ModerationStatus.FLAGGED] } },
          ...(ctx.blockedIds.length > 0 ? [{ authorId: { notIn: ctx.blockedIds } }] : []),
        ],
      },
    };

    const [rows, total] = await Promise.all([
      this.prisma.postBookmark.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { post: { include: POST_INCLUDE } },
      }),
      this.prisma.postBookmark.count({ where }),
    ]);

    const items = await this.hydratePosts(
      rows.map((r) => r.post),
      actor.id,
    );

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ==================== REPORTING & MODERATION ====================

  async reportPost(postId: string, dto: ReportPostDto, actor: AuthUser, ipAddress?: string) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: POST_INCLUDE,
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    this.assertCanViewPost(post, ctx);

    if (post.authorId === actor.id) {
      throw new BadRequestException('You cannot report your own post.');
    }

    await this.prisma.$transaction(async (tx) => {
      if (post.moderationStatus === ModerationStatus.APPROVED) {
        await tx.post.update({
          where: { id: postId },
          data: { moderationStatus: ModerationStatus.FLAGGED },
        });
      }

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'POST_REPORTED',
          entityType: 'Post',
          entityId: postId,
          metadata: {
            reason: dto.reason,
            details: dto.details ?? null,
          },
          ipAddress: ipAddress ?? null,
        },
      });
    });

    return { reported: true, postId, status: 'SUBMITTED_FOR_REVIEW' };
  }

  async moderatePost(postId: string, dto: ModeratePostDto, actor: AuthUser, ipAddress?: string) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: { targets: { select: { collegeId: true } } },
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    const ctx = await this.buildViewerContext(actor);
    if (!this.hasModerationAuthority(post, ctx)) {
      throw new ForbiddenException('You do not have moderation authority over this post.');
    }

    const updated = await this.prisma.post.update({
      where: { id: postId },
      data: { moderationStatus: dto.status },
    });

    await this.auditService.log({
      actorUserId: actor.id,
      action: `POST_MODERATED_${dto.status}`,
      entityType: 'Post',
      entityId: postId,
      metadata: { status: dto.status, remarks: dto.remarks ?? null },
      ipAddress,
    });

    return updated;
  }

  // ==================== TARGETING & VISIBILITY HELPERS ====================

  private async getCommentReactionMap(
    commentIds: string[],
    viewerId: string | null,
  ): Promise<
    Map<
      string,
      {
        reactionCount: number;
        reactionBreakdown: Record<string, number>;
        myReaction: string | null;
      }
    >
  > {
    const result = new Map<
      string,
      {
        reactionCount: number;
        reactionBreakdown: Record<string, number>;
        myReaction: string | null;
      }
    >();
    if (commentIds.length === 0) return result;

    const [grouped, viewerRows] = await Promise.all([
      this.prisma.postCommentReaction.groupBy({
        by: ['commentId', 'type'],
        where: { commentId: { in: commentIds } },
        _count: { _all: true },
      }),
      viewerId
        ? this.prisma.postCommentReaction.findMany({
            where: { commentId: { in: commentIds }, userId: viewerId },
            select: { commentId: true, type: true },
          })
        : Promise.resolve([] as { commentId: string; type: string }[]),
    ]);

    for (const row of grouped) {
      const entry = result.get(row.commentId) ?? {
        reactionCount: 0,
        reactionBreakdown: {},
        myReaction: null,
      };
      entry.reactionBreakdown[row.type] = row._count._all;
      entry.reactionCount += row._count._all;
      result.set(row.commentId, entry);
    }

    for (const vr of viewerRows) {
      const entry = result.get(vr.commentId) ?? {
        reactionCount: 0,
        reactionBreakdown: {},
        myReaction: null,
      };
      entry.myReaction = vr.type;
      result.set(vr.commentId, entry);
    }

    return result;
  }

  private async getReplyCountMap(
    postId: string,
    parentIds: string[],
    blockedIds: string[],
  ): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (parentIds.length === 0) return map;

    const grouped = await this.prisma.postComment.groupBy({
      by: ['parentId'],
      where: {
        postId,
        parentId: { in: parentIds },
        author: { accountStatus: AccountStatus.ACTIVE },
        ...(blockedIds.length > 0 ? { authorId: { notIn: blockedIds } } : {}),
      },
      _count: { _all: true },
    });

    for (const row of grouped) {
      if (row.parentId) {
        map.set(row.parentId, row._count._all);
      }
    }
    return map;
  }

  private flattenCommentAuthor(author: {
    id: string;
    fullName: string;
    profile: { headline: string | null; profileImageUrl: string | null } | null;
  }) {
    return {
      id: author.id,
      fullName: author.fullName,
      headline: author.profile?.headline ?? null,
      profileImageUrl: author.profile?.profileImageUrl ?? null,
    };
  }

  private async validatePostTargeting(
    scope: VisibilityScope,
    postType: PostType,
    rawOrgId: string | undefined,
    rawTargets: PostTargetInputDto[] | undefined,
    ctx: ViewerFeedContext,
  ): Promise<{ organizationId: string | null; dedupedTargets: PostTargetInputDto[] }> {
    const isOfficialType = postType === PostType.ANNOUNCEMENT || postType === PostType.EVENT;
    const isAnyAdmin = ctx.isSuperAdmin || ctx.adminOrgIds.size > 0 || ctx.staffCollegeIds.size > 0;

    if (isOfficialType && !isAnyAdmin) {
      throw new ForbiddenException('Only authorized administrators can publish official announcements or event posts.');
    }

    if (scope === VisibilityScope.ORGANIZATION) {
      if (!rawOrgId) {
        throw new BadRequestException('organizationId is required when visibilityScope is ORGANIZATION.');
      }

      const org = await this.prisma.organization.findUnique({
        where: { id: rawOrgId },
        select: { id: true },
      });
      if (!org) {
        throw new BadRequestException('Organization not found.');
      }

      const hasOrgAccess =
        ctx.isSuperAdmin ||
        ctx.adminOrgIds.has(rawOrgId) ||
        (!isOfficialType && ctx.memberOrgIds.has(rawOrgId));

      if (!hasOrgAccess) {
        throw new ForbiddenException('You do not have permission to post to this organization.');
      }

      return { organizationId: rawOrgId, dedupedTargets: [] };
    }

    if (scope === VisibilityScope.SELECTED_COLLEGES) {
      if (!rawTargets || rawTargets.length === 0) {
        throw new BadRequestException(
          'At least one target college is required when visibilityScope is SELECTED_COLLEGES.',
        );
      }

      const uniqueMap = new Map<string, PostTargetInputDto>();
      for (const t of rawTargets) {
        const key = `${t.collegeId}:${t.departmentId ?? ''}:${t.batchId ?? ''}`;
        if (!uniqueMap.has(key)) {
          uniqueMap.set(key, t);
        }
      }
      const dedupedTargets = [...uniqueMap.values()];

      const collegeIds = [...new Set(dedupedTargets.map((t) => t.collegeId))];
      const deptIds = [
        ...new Set(dedupedTargets.map((t) => t.departmentId).filter((v): v is string => Boolean(v))),
      ];
      const batchIds = [
        ...new Set(dedupedTargets.map((t) => t.batchId).filter((v): v is string => Boolean(v))),
      ];

      const [colleges, depts, batches] = await Promise.all([
        this.prisma.college.findMany({
          where: { id: { in: collegeIds } },
          select: { id: true },
        }),
        deptIds.length > 0
          ? this.prisma.department.findMany({
              where: { id: { in: deptIds } },
              select: { id: true, collegeId: true },
            })
          : Promise.resolve([]),
        batchIds.length > 0
          ? this.prisma.batch.findMany({
              where: { id: { in: batchIds } },
              select: { id: true, collegeId: true },
            })
          : Promise.resolve([]),
      ]);

      const validCollegeSet = new Set(colleges.map((c) => c.id));
      const deptCollegeMap = new Map(depts.map((d) => [d.id, d.collegeId]));
      const batchCollegeMap = new Map(batches.map((b) => [b.id, b.collegeId]));
      const approvedCollegeSet = new Set(ctx.approvedEduRecords.map((r) => r.collegeId));

      for (const target of dedupedTargets) {
        if (!validCollegeSet.has(target.collegeId)) {
          throw new BadRequestException(`College not found: ${target.collegeId}`);
        }
        if (target.departmentId && deptCollegeMap.get(target.departmentId) !== target.collegeId) {
          throw new BadRequestException('Target department does not belong to the specified college.');
        }
        if (target.batchId && batchCollegeMap.get(target.batchId) !== target.collegeId) {
          throw new BadRequestException('Target batch does not belong to the specified college.');
        }

        const canTargetCollege =
          ctx.isSuperAdmin ||
          ctx.staffCollegeIds.has(target.collegeId) ||
          (!isOfficialType && approvedCollegeSet.has(target.collegeId));

        if (!canTargetCollege) {
          throw new ForbiddenException(
            `You are not authorized to target college: ${target.collegeId}`,
          );
        }
      }

      if (isOfficialType) {
        const canPublishOfficial =
          await this.hierarchyScope.canPublishOfficialPostForColleges(
            ctx,
            collegeIds,
          );
        if (!canPublishOfficial) {
          throw new ForbiddenException(
            'Your college settings require College Admin permission to publish official announcements or event posts.',
          );
        }
      }

      return { organizationId: null, dedupedTargets };
    }

    if (isOfficialType && scope === VisibilityScope.GLOBAL && !ctx.isSuperAdmin) {
      throw new ForbiddenException('Only Super Admins can publish global official announcements.');
    }

    return { organizationId: null, dedupedTargets: [] };
  }

  private buildVisibilityWhere(ctx: ViewerFeedContext): Prisma.PostWhereInput {
    if (!ctx.userId) {
      return { visibilityScope: VisibilityScope.GLOBAL };
    }

    const orClauses: Prisma.PostWhereInput[] = [
      { authorId: ctx.userId },
      { visibilityScope: VisibilityScope.GLOBAL },
    ];

    if (ctx.isSuperAdmin) {
      orClauses.push({
        visibilityScope: {
          in: [
            VisibilityScope.ORGANIZATION,
            VisibilityScope.SELECTED_COLLEGES,
            VisibilityScope.CONNECTIONS_ONLY,
          ],
        },
      });
      return { OR: orClauses };
    }

    if (ctx.connectedIds.length > 0) {
      orClauses.push({
        AND: [
          { visibilityScope: VisibilityScope.CONNECTIONS_ONLY },
          { authorId: { in: ctx.connectedIds } },
        ],
      });
    }

    const orgIdList = [...new Set([...ctx.adminOrgIds, ...ctx.memberOrgIds])];
    if (orgIdList.length > 0) {
      orClauses.push({
        AND: [
          { visibilityScope: VisibilityScope.ORGANIZATION },
          { organizationId: { in: orgIdList } },
        ],
      });
    }

    const targetMatches = this.buildTargetMatchConditions(ctx);
    if (targetMatches.length > 0) {
      orClauses.push({
        AND: [
          { visibilityScope: VisibilityScope.SELECTED_COLLEGES },
          { targets: { some: { OR: targetMatches } } },
        ],
      });
    }

    return { OR: orClauses };
  }

  private async buildMyCollegeOnlyFilter(
    ctx: ViewerFeedContext,
    specificCollegeId?: string,
  ): Promise<Prisma.PostWhereInput | null> {
    if (specificCollegeId) {
      const college = await this.prisma.college.findUnique({
        where: { id: specificCollegeId },
        select: { id: true, organizationId: true },
      });
      if (!college) return null;

      const scopedOr: Prisma.PostWhereInput[] = [];
      if (college.organizationId) {
        scopedOr.push({
          visibilityScope: VisibilityScope.ORGANIZATION,
          organizationId: college.organizationId,
        });
      }

      if (ctx.isSuperAdmin || ctx.staffCollegeIds.has(specificCollegeId)) {
        scopedOr.push({
          visibilityScope: VisibilityScope.SELECTED_COLLEGES,
          targets: { some: { collegeId: specificCollegeId } },
        });
      } else {
        const eduMatches = ctx.approvedEduRecords
          .filter((r) => r.collegeId === specificCollegeId)
          .map((rec) => this.eduRecordToTargetMatch(rec));
        if (eduMatches.length > 0) {
          scopedOr.push({
            visibilityScope: VisibilityScope.SELECTED_COLLEGES,
            targets: { some: { OR: eduMatches } },
          });
        }
      }

      return scopedOr.length > 0 ? { OR: scopedOr } : null;
    }

    const orClauses: Prisma.PostWhereInput[] = [];
    const orgIdList = [...new Set([...ctx.adminOrgIds, ...ctx.memberOrgIds])];

    if (ctx.isSuperAdmin) {
      return {
        visibilityScope: {
          in: [VisibilityScope.ORGANIZATION, VisibilityScope.SELECTED_COLLEGES],
        },
      };
    }

    if (orgIdList.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.ORGANIZATION,
        organizationId: { in: orgIdList },
      });
    }

    const targetMatches = this.buildTargetMatchConditions(ctx);
    if (targetMatches.length > 0) {
      orClauses.push({
        visibilityScope: VisibilityScope.SELECTED_COLLEGES,
        targets: { some: { OR: targetMatches } },
      });
    }

    return orClauses.length > 0 ? { OR: orClauses } : null;
  }

  private buildTargetMatchConditions(ctx: ViewerFeedContext): Prisma.PostTargetWhereInput[] {
    const conditions: Prisma.PostTargetWhereInput[] = [];

    if (ctx.staffCollegeIds.size > 0) {
      conditions.push({ collegeId: { in: [...ctx.staffCollegeIds] } });
    }

    for (const rec of ctx.approvedEduRecords) {
      conditions.push(this.eduRecordToTargetMatch(rec));
    }

    return conditions;
  }

  private eduRecordToTargetMatch(rec: ApprovedEduScope): Prisma.PostTargetWhereInput {
    return {
      collegeId: rec.collegeId,
      AND: [
        rec.departmentId
          ? { OR: [{ departmentId: null }, { departmentId: rec.departmentId }] }
          : { departmentId: null },
        rec.batchId
          ? { OR: [{ batchId: null }, { batchId: rec.batchId }] }
          : { batchId: null },
      ],
    };
  }

  private assertCanViewPost(post: PostWithRelations, ctx: ViewerFeedContext) {
    if (ctx.userId && ctx.blockedIds.includes(post.authorId)) {
      throw new ForbiddenException('You cannot access this post.');
    }

    if (post.moderationStatus === ModerationStatus.REMOVED && !ctx.isSuperAdmin) {
      throw new NotFoundException('Post has been removed.');
    }

    if (post.authorId === ctx.userId) return;

    if (post.publishedAt > new Date() && !ctx.isSuperAdmin) {
      throw new NotFoundException('Post not found.');
    }

    if (post.moderationStatus === ModerationStatus.PENDING && !ctx.isSuperAdmin) {
      throw new NotFoundException('Post not found.');
    }

    switch (post.visibilityScope) {
      case VisibilityScope.GLOBAL:
        return;

      case VisibilityScope.PRIVATE:
        throw new ForbiddenException('This post is private.');

      case VisibilityScope.CONNECTIONS_ONLY:
        if (ctx.isSuperAdmin || ctx.connectedIds.includes(post.authorId)) return;
        throw new ForbiddenException('This post is visible to connections only.');

      case VisibilityScope.ORGANIZATION:
        if (
          ctx.isSuperAdmin ||
          (post.organizationId &&
            (ctx.adminOrgIds.has(post.organizationId) || ctx.memberOrgIds.has(post.organizationId)))
        ) {
          return;
        }
        throw new ForbiddenException('This post is restricted to its organization.');

      case VisibilityScope.SELECTED_COLLEGES: {
        if (ctx.isSuperAdmin) return;
        const allowed = post.targets.some((t) => {
          if (ctx.staffCollegeIds.has(t.collegeId)) return true;
          return ctx.approvedEduRecords.some(
            (rec) =>
              rec.collegeId === t.collegeId &&
              (!t.departmentId || t.departmentId === rec.departmentId) &&
              (!t.batchId || t.batchId === rec.batchId),
          );
        });
        if (allowed) return;
        throw new ForbiddenException('This post is restricted to selected colleges/batches.');
      }
    }
  }

  private hasModerationAuthority(
    post: {
      organizationId: string | null;
      visibilityScope: VisibilityScope;
      targets: { collegeId: string }[];
    },
    ctx: ViewerFeedContext,
  ): boolean {
    if (ctx.isSuperAdmin) return true;
    if (
      post.visibilityScope === VisibilityScope.ORGANIZATION &&
      post.organizationId &&
      ctx.adminOrgIds.has(post.organizationId)
    ) {
      return true;
    }
    if (
      post.visibilityScope === VisibilityScope.SELECTED_COLLEGES &&
      post.targets.some((t) => ctx.staffCollegeIds.has(t.collegeId))
    ) {
      return true;
    }
    return false;
  }

  private async buildViewerContext(viewer: AuthUser | null): Promise<ViewerFeedContext> {
    const base = await this.hierarchyScope.buildViewerContext(viewer);
    if (!viewer) {
      return { ...base, connectedIds: [], followingIds: [], blockedIds: [] };
    }

    const [connectionRows, followRows] = await Promise.all([
      this.prisma.userConnection.findMany({
        where: {
          status: { in: [ConnectionStatus.ACCEPTED, ConnectionStatus.BLOCKED] },
          OR: [{ requesterId: viewer.id }, { addresseeId: viewer.id }],
        },
        select: { requesterId: true, addresseeId: true, status: true },
      }),
      this.prisma.userFollow.findMany({
        where: { followerId: viewer.id },
        select: { followingId: true },
      }),
    ]);

    const connectedIds: string[] = [];
    const blockedIds: string[] = [];
    for (const row of connectionRows) {
      const peerId = row.requesterId === viewer.id ? row.addresseeId : row.requesterId;
      if (row.status === ConnectionStatus.BLOCKED) {
        blockedIds.push(peerId);
      } else if (row.status === ConnectionStatus.ACCEPTED) {
        connectedIds.push(peerId);
      }
    }

    return {
      ...base,
      connectedIds,
      followingIds: followRows.map((f) => f.followingId),
      blockedIds,
    };
  }

  private async hydratePosts(posts: PostWithRelations[], viewerId: string | null) {
    if (posts.length === 0) return [];

    const postIds = posts.map((p) => p.id);
    const reactionMap = new Map<string, string>();
    const bookmarkSet = new Set<string>();
    const breakdownMap = new Map<string, Record<string, number>>();

    const [groupedReactions, viewerRows] = await Promise.all([
      this.prisma.postReaction.groupBy({
        by: ['postId', 'type'],
        where: { postId: { in: postIds } },
        _count: { _all: true },
      }),
      viewerId
        ? Promise.all([
            this.prisma.postReaction.findMany({
              where: { userId: viewerId, postId: { in: postIds } },
              select: { postId: true, type: true },
            }),
            this.prisma.postBookmark.findMany({
              where: { userId: viewerId, postId: { in: postIds } },
              select: { postId: true },
            }),
          ])
        : Promise.resolve([[], []] as [
            { postId: string; type: string }[],
            { postId: string }[],
          ]),
    ]);

    for (const row of groupedReactions) {
      const current = breakdownMap.get(row.postId) ?? {};
      current[row.type] = row._count._all;
      breakdownMap.set(row.postId, current);
    }

    const [viewerReactions, viewerBookmarks] = viewerRows;
    for (const r of viewerReactions) reactionMap.set(r.postId, r.type);
    for (const b of viewerBookmarks) bookmarkSet.add(b.postId);

    return posts.map((p) => ({
      id: p.id,
      content: p.content,
      postType: p.postType,
      mediaUrls: p.mediaUrls,
      visibilityScope: p.visibilityScope,
      moderationStatus: p.moderationStatus,
      isSponsored: p.isSponsored,
      publishedAt: p.publishedAt,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      author: {
        id: p.author.id,
        fullName: p.author.fullName,
        headline: p.author.profile?.headline ?? null,
        profileImageUrl: p.author.profile?.profileImageUrl ?? null,
      },
      organization: p.organization,
      targets: p.targets.map((t) => ({
        college: {
          id: t.college.id,
          name: t.college.name,
          slug: t.college.slug,
          logoUrl: t.college.logoUrl,
        },
        department: t.department,
        batch: t.batch,
      })),
      counts: {
        comments: p._count.comments,
        reactions: p._count.reactions,
        bookmarks: p._count.bookmarks,
      },
      reactionBreakdown: breakdownMap.get(p.id) ?? {},
      myReaction: viewerId ? (reactionMap.get(p.id) ?? null) : null,
      isBookmarked: viewerId ? bookmarkSet.has(p.id) : false,
    }));
  }
}
