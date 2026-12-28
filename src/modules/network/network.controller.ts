import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { NetworkService } from './network.service.js';
import { ListFollowsQueryDto, SendConnectionRequestDto } from './dto/network.dto.js';

@ApiTags('Networking (Follow, Connect & Block)')
@ApiBearerAuth()
@Controller()
export class NetworkController {
  constructor(private readonly networkService: NetworkService) {}

  // ==================== BLOCK / RELATIONSHIP ====================

  @Get('users/blocked')
  @ApiOperation({ summary: 'List users blocked by current user' })
  listBlockedUsers(@Query() query: PaginationQueryDto, @CurrentUser() user: AuthUser) {
    return this.networkService.listBlockedUsers(query, user);
  }

  @Get('users/:id/relationship')
  @ApiOperation({ summary: 'Get follow/connection/block status with a target user' })
  getRelationship(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.getRelationshipStatus(id, user);
  }

  @Post('users/:id/block')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Block a user (also removes follows in both directions)' })
  blockUser(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.blockUser(id, user);
  }

  @Delete('users/:id/block')
  @ApiOperation({ summary: 'Unblock a user' })
  unblockUser(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.unblockUser(id, user);
  }

  // ==================== FOLLOW / UNFOLLOW ====================

  @Post('users/:id/follow')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Follow a user' })
  followUser(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.followUser(id, user);
  }

  @Delete('users/:id/follow')
  @ApiOperation({ summary: 'Unfollow a user' })
  unfollowUser(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.unfollowUser(id, user);
  }

  @Get('followers')
  @ApiOperation({ summary: 'List followers for current user or specified userId' })
  listFollowers(@Query() query: ListFollowsQueryDto, @CurrentUser() user: AuthUser) {
    return this.networkService.listFollowers(query, user);
  }

  @Get('following')
  @ApiOperation({ summary: 'List users followed by current user or specified userId' })
  listFollowing(@Query() query: ListFollowsQueryDto, @CurrentUser() user: AuthUser) {
    return this.networkService.listFollowing(query, user);
  }

  // ==================== CONNECTIONS ====================

  @Post('connections/request')
  @ApiOperation({ summary: 'Send a connection request' })
  sendConnectionRequest(
    @Body() dto: SendConnectionRequestDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.sendConnectionRequest(dto.addresseeId, user);
  }

  @Get('connections/requests/incoming')
  @ApiOperation({ summary: 'List incoming pending connection requests' })
  listIncoming(@Query() query: PaginationQueryDto, @CurrentUser() user: AuthUser) {
    return this.networkService.listIncomingRequests(query, user);
  }

  @Get('connections/requests/sent')
  @ApiOperation({ summary: 'List outgoing pending connection requests' })
  listSent(@Query() query: PaginationQueryDto, @CurrentUser() user: AuthUser) {
    return this.networkService.listSentRequests(query, user);
  }

  @Get('connections')
  @ApiOperation({ summary: 'List accepted connections' })
  listConnections(@Query() query: PaginationQueryDto, @CurrentUser() user: AuthUser) {
    return this.networkService.listConnections(query, user);
  }

  @Post('connections/:id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept a pending connection request' })
  acceptConnection(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.acceptConnection(id, user);
  }

  @Post('connections/:id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a pending connection request' })
  rejectConnection(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.rejectConnection(id, user);
  }

  @Delete('connections/:id')
  @ApiOperation({ summary: 'Remove an accepted connection or withdraw a pending request' })
  removeConnection(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.networkService.removeConnection(id, user);
  }
}
