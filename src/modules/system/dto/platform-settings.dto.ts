import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';

const emptyToNull = ({ value }: { value: unknown }) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  return value;
};

export class UpdatePlatformSettingsDto {
  // ==================== PUBLIC (LOGGED-OUT GUEST) VISIBILITY ====================

  @ApiPropertyOptional({
    description: 'Allow logged-out visitors to browse Colleges Directory',
  })
  @IsOptional()
  @IsBoolean()
  publicColleges?: boolean;

  @ApiPropertyOptional({
    description: 'Allow logged-out visitors to browse Jobs Board',
  })
  @IsOptional()
  @IsBoolean()
  publicJobs?: boolean;

  @ApiPropertyOptional({
    description: 'Allow logged-out visitors to browse Events',
  })
  @IsOptional()
  @IsBoolean()
  publicEvents?: boolean;

  @ApiPropertyOptional({
    description: 'Allow logged-out visitors to browse News & Articles',
  })
  @IsOptional()
  @IsBoolean()
  publicArticles?: boolean;

  @ApiPropertyOptional({
    description: 'Allow logged-out visitors to view Global Community Feed',
  })
  @IsOptional()
  @IsBoolean()
  publicFeed?: boolean;

  @ApiPropertyOptional({
    description: 'Allow logged-out visitors to browse Alumni Directory',
  })
  @IsOptional()
  @IsBoolean()
  publicDirectory?: boolean;

  // ==================== DEFAULT CLOUDINARY MEDIA FALLBACKS ====================

  @ApiPropertyOptional({
    nullable: true,
    description: 'Default Cloudinary banner URL for Events (send null or "" to reset)',
  })
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  defaultEventBannerUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Default Cloudinary cover URL for Articles (send null or "" to reset)',
  })
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  defaultArticleCoverUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Default Cloudinary cover URL for User Profiles (send null or "" to reset)',
  })
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  defaultProfileCoverUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Default Cloudinary cover URL for College Pages (send null or "" to reset)',
  })
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  defaultCollegeCoverUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Default Cloudinary logo URL for Colleges (send null or "" to reset)',
  })
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  defaultCollegeLogoUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Default Cloudinary logo URL for Companies (send null or "" to reset)',
  })
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  defaultCompanyLogoUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Optional default Cloudinary avatar URL for Users (send null or "" to use initials)',
  })
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1000)
  defaultUserAvatarUrl?: string | null;
}
