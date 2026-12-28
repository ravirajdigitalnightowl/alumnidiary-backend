import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { OptionalJwtAuthGuard } from '../../common/gaurds/optional-jwt-auth.guard.js';
import { DirectoryService } from './directory.service.js';
import { DirectorySearchQueryDto } from './dto/network.dto.js';

@ApiTags('Alumni Directory')
@Controller()
export class DirectoryController {
  constructor(private readonly directoryService: DirectoryService) {}

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('directory/alumni')
  @ApiOperation({
    summary: 'Search alumni and students globally with privacy-aware filters',
  })
  searchGlobal(
    @Query() query: DirectorySearchQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.directoryService.searchAlumni(query, user ?? null);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('colleges/:collegeId/alumni')
  @ApiOperation({
    summary: 'List and filter alumni/students belonging to a specific college',
  })
  searchByCollege(
    @Param('collegeId', ParseUUIDPipe) collegeId: string,
    @Query() query: DirectorySearchQueryDto,
    @CurrentUser() user: AuthUser | null,
  ) {
    return this.directoryService.searchAlumni(
      { ...query, collegeId },
      user ?? null,
    );
  }
}
