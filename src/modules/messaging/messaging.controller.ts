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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { MessagingGateway } from './messaging.gateway.js';
import { MessagingService } from './messaging.service.js';
import {
  CreateOrGetConversationDto,
  ListConversationsQueryDto,
  ListMessagesQueryDto,
  OnlineStatusQueryDto,
  SendMessageDto,
} from './dto/messaging.dto.js';

@ApiTags('Real-Time Messaging (1-to-1 Chat)')
@ApiBearerAuth()
@Controller('messaging')
export class MessagingController {
  constructor(
    private readonly messagingService: MessagingService,
    private readonly messagingGateway: MessagingGateway,
  ) {}

  // ==================== STATIC ROUTES FIRST ====================

  @Get('unread-count')
  @ApiOperation({ summary: 'Get total unread messages badge count (excludes blocked peers)' })
  getUnreadCount(@CurrentUser() user: AuthUser) {
    return this.messagingService.getUnreadCount(user.id);
  }

  @Get('online-status')
  @ApiOperation({ summary: 'Check online status for accepted connections (privacy-safe)' })
  async getOnlineStatus(@Query() query: OnlineStatusQueryDto, @CurrentUser() user: AuthUser) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const candidateIds = query.userIds
      .split(',')
      .map((s) => s.trim())
      .filter((s) => uuidRegex.test(s));

    const allowedIds = await this.messagingService.filterAllowedOnlinePeers(user.id, candidateIds);
    const statuses: Record<string, boolean> = {};
    for (const id of allowedIds) {
      statuses[id] = this.messagingGateway.isUserOnline(id);
    }
    return { statuses };
  }

  @Post('conversations')
  @ApiOperation({ summary: 'Open or get a 1-to-1 conversation with an accepted connection' })
  createOrGetConversation(
    @Body() dto: CreateOrGetConversationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.messagingService.getOrCreateConversation(dto.peerUserId, user);
  }

  @Get('conversations')
  @ApiOperation({ summary: 'List active conversations with unread counts and peer summaries' })
  listConversations(@Query() query: ListConversationsQueryDto, @CurrentUser() user: AuthUser) {
    return this.messagingService.listConversations(query, user);
  }

  @Delete('messages/:messageId')
  @ApiOperation({ summary: 'Soft-delete a message sent by the current user' })
  async deleteMessage(
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser() user: AuthUser,
  ) {
    const result = await this.messagingService.deleteMessage(messageId, user.id);
    this.messagingGateway.emitMessageDeleted(
      result.conversationId,
      result.peerUserId,
      user.id,
      result.messageId,
    );
    return { deleted: result.deleted, messageId: result.messageId };
  }

  // ==================== PARAMETERIZED CONVERSATION ROUTES ====================

  @Get('conversations/:id')
  @ApiOperation({ summary: 'Get conversation summary by UUID' })
  getConversation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.messagingService.getConversationById(id, user);
  }

  @Get('conversations/:id/messages')
  @ApiOperation({ summary: 'Fetch paginated message history (cursor-based, chronological page)' })
  listMessages(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListMessagesQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.messagingService.listMessages(id, query, user);
  }

  @Post('conversations/:id/messages')
  @ApiOperation({ summary: 'Send a message via REST (also broadcasts live via Socket.IO)' })
  async sendMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendMessageDto,
    @CurrentUser() user: AuthUser,
  ) {
    const result = await this.messagingService.sendMessage(id, dto, {
      id: user.id,
      fullName: user.fullName,
    });
    this.messagingGateway.emitNewMessage(
      id,
      result.recipientId,
      user.id,
      result.message,
      result.senderName,
      result.previewText,
    );
    return result.message;
  }

  @Patch('conversations/:id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark all unread peer messages in a conversation as read' })
  async markRead(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    const result = await this.messagingService.markConversationRead(id, user.id);
    if (result.updatedCount > 0) {
      this.messagingGateway.emitMessagesRead(
        id,
        result.peerUserId,
        user.id,
        result.readAt,
        result.updatedCount,
      );
    }
    return {
      conversationId: result.conversationId,
      updatedCount: result.updatedCount,
      readAt: result.readAt,
    };
  }
}
