import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

const emptyToUndefined = ({ value }: { value: unknown }) => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value === null ? undefined : value;
};

const emptyToNull = ({ value }: { value: unknown }) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  return value;
};

const emptyNumberToUndefined = ({ value }: { value: unknown }) => {
  if (value === '' || value === null || value === undefined) return undefined;
  const num = Number(value);
  return Number.isNaN(num) ? value : num;
};

const emptyNumberToNull = ({ value }: { value: unknown }) => {
  if (value === undefined) return undefined;
  if (value === '' || value === null) return null;
  const num = Number(value);
  return Number.isNaN(num) ? value : num;
};

export class ListAcademicStructureQueryDto {
  @ApiPropertyOptional({
    description: 'Return only active departments, courses, and batches (used in signup/profile forms)',
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' || value === true
      ? true
      : value === 'false' || value === false
        ? false
        : value,
  )
  @IsBoolean()
  activeOnly?: boolean;
}

export class CreateAcademicDepartmentDto {
  @ApiProperty({ example: 'Computer Science & Engineering' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'CSE' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(20)
  code?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateAcademicDepartmentDto {
  @ApiPropertyOptional({ example: 'Computer Science & Engineering' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'CSE', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(20)
  code?: string | null;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateAcademicCourseDto {
  @ApiProperty({ example: 'B.Tech' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 4 })
  @Transform(emptyNumberToUndefined)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  durationYrs?: number;

  @ApiPropertyOptional({ description: 'Optional department UUID to link this course to' })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUUID()
  departmentId?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateAcademicCourseDto {
  @ApiPropertyOptional({ example: 'B.Tech Computer Science' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 4, nullable: true })
  @Transform(emptyNumberToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  durationYrs?: number | null;

  @ApiPropertyOptional({
    description: 'Link to a department UUID, or send null / empty string to unlink',
    nullable: true,
  })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsUUID()
  departmentId?: string | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateAcademicBatchDto {
  @ApiProperty({ example: 2025 })
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2040)
  graduationYear!: number;

  @ApiPropertyOptional({ example: 'Class of 2025' })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateAcademicBatchDto {
  @ApiPropertyOptional({ example: 2026 })
  @Transform(emptyNumberToUndefined)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1950)
  @Max(2040)
  graduationYear?: number;

  @ApiPropertyOptional({ example: 'Class of 2026', nullable: true })
  @Transform(emptyToNull)
  @ValidateIf((_, val) => val !== null && val !== undefined)
  @IsString()
  @MaxLength(80)
  label?: string | null;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
