import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MessageType } from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateOrGetConversationDto {
  @ApiProperty({ description: 'Accepted connection user UUID to chat with' })
  @IsUUID()
  peerUserId!: string;
}

export class ListConversationsQueryDto extends PaginationQueryDto {}

export class ListMessagesQueryDto {
  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;

  @ApiPropertyOptional({ description: 'Message UUID cursor — fetch messages older than this message' })
  @IsOptional()
  @IsUUID()
  before?: string;
}

export class SendMessageDto {
  @ApiPropertyOptional({ enum: MessageType, default: MessageType.TEXT })
  @IsOptional()
  @IsEnum(MessageType)
  type?: MessageType = MessageType.TEXT;

  @ApiPropertyOptional({
    example: 'Hi! Are you attending the Noida alumni meetup?',
    description: 'Required for TEXT messages; optional caption for IMAGE/FILE messages.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  content?: string;

  @ApiPropertyOptional({
    description: 'Confirmed Cloudinary URL (required when type is IMAGE or FILE)',
  })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  attachmentUrl?: string;

  @ApiPropertyOptional({ example: 'meetup-agenda.pdf' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  attachmentName?: string;
}

export class OnlineStatusQueryDto {
  @ApiProperty({
    description: 'Comma-separated peer UUIDs (max 50). Returns status only for accepted connections.',
    example: 'uuid1,uuid2',
  })
  @IsString()
  @MaxLength(2500)
  userIds!: string;
}

// ==================== SOCKET.IO PAYLOAD TYPES ====================

export interface WsJoinConversationPayload {
  conversationId: string;
}

export interface WsSendMessagePayload {
  conversationId: string;
  type?: MessageType;
  content?: string;
  attachmentUrl?: string;
  attachmentName?: string;
}

export interface WsMarkReadPayload {
  conversationId: string;
}

export interface WsTypingPayload {
  conversationId: string;
}

export interface WsAckResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}
