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
import { FeedService } from './feed.service.js';
import {
  CreateCommentDto,
  CreatePostDto,
  FeedQueryDto,
  ListReactionsQueryDto,
  ModeratePostDto,
  PostReactionType,
  ReactPostDto,
  ReportPostDto,
  UpdatePostDto,
} from './dto/feed.dto.js';

@ApiTags('Social Feed & Posts')
@Controller('posts')
export class FeedController {
  constructor(private readonly feedService: FeedService) {}

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a post with flexible multi-college visibility targeting' })
  createPost(@Body() dto: CreatePostDto, @CurrentUser() user: AuthUser) {
    return this.feedService.createPost(dto, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('feed')
  @ApiOperation({ summary: 'Fetch personalized or public feed with tab/type/college filters' })
  getFeed(@Query() query: FeedQueryDto, @CurrentUser() user: AuthUser | null) {
    return this.feedService.getFeed(query, user ?? null);
  }

  @Get('bookmarks')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bookmarked posts visible to the current user' })
  listBookmarks(@Query() query: PaginationQueryDto, @CurrentUser() user: AuthUser) {
    return this.feedService.listBookmarks(query, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('comments/:commentId/reactions')
  @ApiOperation({ summary: 'List users who reacted to a comment (paginated, filterable by type)' })
  listCommentReactions(
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @Query() query: ListReactionsQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.feedService.listCommentReactions(commentId, query, user ?? null);
  }

  @Post('comments/:commentId/reactions')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle or switch Facebook-style reaction on a comment or reply' })
  toggleCommentReaction(
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @Body() dto: ReactPostDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.feedService.toggleCommentReaction(
      commentId,
      dto.type ?? PostReactionType.LIKE,
      user,
    );
  }

  @Delete('comments/:commentId/reactions')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove reaction from a comment or reply' })
  removeCommentReaction(
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.feedService.removeCommentReaction(commentId, user);
  }

  @Delete('comments/:commentId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a comment (comment author, post author, or scoped admin)' })
  deleteComment(
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.feedService.deleteComment(commentId, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  @ApiOperation({ summary: 'Get a single post by ID (visibility-checked)' })
  getPostById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.feedService.getPostById(id, user ?? null);
  }

  @Put(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a post and/or its targeting rules' })
  updatePost(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePostDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.feedService.updatePost(id, dto, user);
  }

  @Delete(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a post (author or scoped moderator/admin)' })
  deletePost(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.feedService.deletePost(id, user, req.ip);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id/comments')
  @ApiOperation({ summary: 'List paginated top-level comments with nested reply previews and counts' })
  listComments(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.feedService.listComments(id, query, user ?? null);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id/comments/:commentId/replies')
  @ApiOperation({ summary: 'List paginated nested replies for a specific comment' })
  listCommentReplies(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.feedService.listCommentReplies(id, commentId, query, user ?? null);
  }

  @Post(':id/comments')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add a comment or nested reply to a post' })
  addComment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCommentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.feedService.addComment(id, dto, user);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id/reactions')
  @ApiOperation({ summary: 'List users who reacted to a post (paginated, filterable by type)' })
  listPostReactions(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListReactionsQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.feedService.listPostReactions(id, query, user ?? null);
  }

  @Post(':id/reactions')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle or switch reaction on a post' })
  toggleReaction(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReactPostDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.feedService.toggleReaction(id, dto.type ?? PostReactionType.LIKE, user);
  }

  @Delete(':id/reactions')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove reaction from a post' })
  removeReaction(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.feedService.removeReaction(id, user);
  }

  @Post(':id/bookmark')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle bookmark on a post' })
  toggleBookmark(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.feedService.toggleBookmark(id, user);
  }

  @Post(':id/report')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Report a post for moderation review' })
  reportPost(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportPostDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.feedService.reportPost(id, dto, user, req.ip);
  }

  @Patch(':id/moderate')
  @ApiBearerAuth()
  @RequireRoles([RoleType.ORG_ADMIN, RoleType.COLLEGE_ADMIN, RoleType.MODERATOR])
  @ApiOperation({ summary: 'Moderate a post status (Super Admin or scoped Admin/Moderator)' })
  moderatePost(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModeratePostDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.feedService.moderatePost(id, dto, user, req.ip);
  }
}
