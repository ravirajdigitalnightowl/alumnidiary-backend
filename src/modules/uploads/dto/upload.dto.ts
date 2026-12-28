import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MediaCategory } from '../../../generated/prisma/client.js';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreatePresignDto {
  @ApiProperty({ enum: MediaCategory, example: MediaCategory.PROFILE_IMAGE })
  @IsEnum(MediaCategory)
  category!: MediaCategory;

  @ApiProperty({ example: 'avatar.webp' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fileName!: string;

  @ApiProperty({ example: 'image/webp' })
  @IsString()
  @MaxLength(100)
  mimeType!: string;

  @ApiProperty({ example: 245760, description: 'Exact file size in bytes' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(52_428_800)
  sizeBytes!: number;
}

export class ListMyUploadsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: MediaCategory })
  @IsOptional()
  @IsEnum(MediaCategory)
  category?: MediaCategory;
}
