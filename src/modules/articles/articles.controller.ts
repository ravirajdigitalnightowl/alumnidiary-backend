import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RoleType } from '../../generated/prisma/client.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { OptionalJwtAuthGuard } from '../../common/gaurds/optional-jwt-auth.guard.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { ArticlesService } from './articles.service.js';
import {
  CreateArticleDto,
  ListArticlesQueryDto,
  ListMyArticlesQueryDto,
  ReviewArticleDto,
  ReviewQueueQueryDto,
  UpdateArticleDto,
} from './dto/article.dto.js';

@ApiTags('News & Articles (Editorial)')
@Controller('articles')
export class ArticlesController {
  constructor(private readonly articlesService: ArticlesService) {}

  // ==================== STATIC ROUTES FIRST ====================

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create an article/news post (draft, review, or scoped publish)' })
  createArticle(
    @Body() dto: CreateArticleDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.articlesService.createArticle(dto, user, req.ip);
  }

  @Get('my')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List articles authored by the current user' })
  listMyArticles(@Query() query: ListMyArticlesQueryDto, @CurrentUser() user: AuthUser) {
    return this.articlesService.listMyArticles(query, user);
  }

  @Get('bookmarks')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bookmarked published articles' })
  listBookmarks(@Query() query: PaginationQueryDto, @CurrentUser() user: AuthUser) {
    return this.articlesService.listBookmarks(query, user);
  }

  @Get('review-queue')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Editorial review queue scoped to admin authority' })
  listReviewQueue(@Query() query: ReviewQueueQueryDto, @CurrentUser() user: AuthUser) {
    return this.articlesService.listReviewQueue(query, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('slug/:slug')
  @ApiOperation({ summary: 'Read a published article by SEO slug' })
  getBySlug(@Param('slug') slug: string, @CurrentUser() user: AuthUser | null) {
    return this.articlesService.getArticleBySlug(slug, user ?? null);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  @ApiOperation({ summary: 'Browse published news & articles with filters' })
  listArticles(@Query() query: ListArticlesQueryDto, @CurrentUser() user: AuthUser | null) {
    return this.articlesService.listArticles(query, user ?? null);
  }

  // ==================== PARAMETERIZED ROUTES ====================

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  @ApiOperation({ summary: 'Read an article by UUID (visibility & status checked)' })
  getById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.articlesService.getArticleById(id, user ?? null);
  }

  @Put(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update article content or targeting' })
  updateArticle(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateArticleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.articlesService.updateArticle(id, dto, user);
  }

  @Delete(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete an article (author or scoped admin)' })
  deleteArticle(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.articlesService.deleteArticle(id, user, req.ip);
  }

  @Patch(':id/submit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit a draft or rejected article for editorial review' })
  submitForReview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.articlesService.submitForReview(id, user);
  }

  @Patch(':id/review')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Approve/publish or reject an article within full admin scope' })
  reviewArticle(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewArticleDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.articlesService.reviewArticle(id, dto, user, req.ip);
  }

  @Patch(':id/archive')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Archive an article (author or scoped admin)' })
  archiveArticle(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.articlesService.archiveArticle(id, user, req.ip);
  }

  @Post(':id/like')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle like on an article' })
  toggleLike(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.articlesService.toggleLike(id, user);
  }

  @Post(':id/bookmark')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle bookmark on an article' })
  toggleBookmark(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.articlesService.toggleBookmark(id, user);
  }
}
