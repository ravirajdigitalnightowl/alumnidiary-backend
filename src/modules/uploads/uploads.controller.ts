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
import { UploadsService } from './uploads.service.js';
import { CreatePresignDto, ListMyUploadsQueryDto } from './dto/upload.dto.js';

@ApiTags('Media Uploads (Cloudinary)')
@ApiBearerAuth()
@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploadsService: UploadsService) {}

  @Post('presign')
  @ApiOperation({ summary: 'Generate signed Cloudinary upload params for direct browser upload' })
  createPresign(@Body() dto: CreatePresignDto, @CurrentUser() user: AuthUser) {
    return this.uploadsService.createPresignedUpload(dto, user);
  }

  @Get('my')
  @ApiOperation({ summary: 'List current user confirmed uploads' })
  listMyUploads(@Query() query: ListMyUploadsQueryDto, @CurrentUser() user: AuthUser) {
    return this.uploadsService.listMyUploads(query, user);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify uploaded object on Cloudinary and finalize record' })
  confirmUpload(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.uploadsService.confirmUpload(id, user);
  }

  @Get(':id/download-url')
  @ApiOperation({ summary: 'Get public URL or short-lived signed download URL' })
  getDownloadUrl(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.uploadsService.getDownloadUrl(id, user);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an uploaded file from Cloudinary' })
  deleteUpload(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.uploadsService.deleteUpload(id, user);
  }
}
