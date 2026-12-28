import crypto from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';
import {
  MediaCategory,
  MediaStatus,
  RoleType,
  ScopeType,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { CreatePresignDto, ListMyUploadsQueryDto } from './dto/upload.dto.js';

type CloudinaryResourceType = 'image' | 'video' | 'raw';
type CloudinaryDeliveryType = 'upload' | 'authenticated';

interface CategoryRule {
  allowedMimeTypes: string[];
  allowedFormats: string[];
  maxBytes: number;
  maxVideoBytes?: number;
  maxVideoDurationSec?: number;
  isPublic: boolean;
  folder: string;
}

const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'application/pdf': 'pdf',
};

// Feed image cap: 10 MB | Feed video cap: 50 MB & 60 seconds
export const POST_MEDIA_LIMITS = {
  imageMaxBytes: 10 * 1024 * 1024,
  videoMaxBytes: 50 * 1024 * 1024,
  videoMaxDurationSec: 60,
} as const;

const CATEGORY_RULES: Record<MediaCategory, CategoryRule> = {
  [MediaCategory.PROFILE_IMAGE]: {
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    allowedFormats: ['jpg', 'png', 'webp'],
    maxBytes: 5 * 1024 * 1024,
    isPublic: true,
    folder: 'alumnidiary/profiles/avatars',
  },
  [MediaCategory.COVER_IMAGE]: {
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    allowedFormats: ['jpg', 'png', 'webp'],
    maxBytes: 8 * 1024 * 1024,
    isPublic: true,
    folder: 'alumnidiary/profiles/covers',
  },
  [MediaCategory.POST_MEDIA]: {
    allowedMimeTypes: [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'video/mp4',
      'video/webm',
      'video/quicktime',
    ],
    allowedFormats: ['jpg', 'png', 'webp', 'gif', 'mp4', 'webm', 'mov'],
    maxBytes: POST_MEDIA_LIMITS.imageMaxBytes,
    maxVideoBytes: POST_MEDIA_LIMITS.videoMaxBytes,
    maxVideoDurationSec: POST_MEDIA_LIMITS.videoMaxDurationSec,
    isPublic: true,
    folder: 'alumnidiary/posts',
  },
  [MediaCategory.EVENT_BANNER]: {
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    allowedFormats: ['jpg', 'png', 'webp'],
    maxBytes: 8 * 1024 * 1024,
    isPublic: true,
    folder: 'alumnidiary/events/banners',
  },
  [MediaCategory.INSTITUTION_LOGO]: {
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    allowedFormats: ['jpg', 'png', 'webp'],
    maxBytes: 5 * 1024 * 1024,
    isPublic: true,
    folder: 'alumnidiary/institutions/logos',
  },
  [MediaCategory.DOCUMENT]: {
    allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png'],
    allowedFormats: ['pdf', 'jpg', 'png'],
    maxBytes: 10 * 1024 * 1024,
    isPublic: false,
    folder: 'alumnidiary/documents',
  },
  [MediaCategory.ARTICLE_COVER]: {
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    allowedFormats: ['jpg', 'png', 'webp'],
    maxBytes: 8 * 1024 * 1024,
    isPublic: true,
    folder: 'alumnidiary/articles/covers',
  },
};

@Injectable()
export class UploadsService {
  private readonly cloudName: string | undefined;
  private readonly apiKey: string | undefined;
  private readonly apiSecret: string | undefined;
  private readonly isConfigured: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    this.cloudName = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
    this.apiKey = this.configService.get<string>('CLOUDINARY_API_KEY');
    this.apiSecret = this.configService.get<string>('CLOUDINARY_API_SECRET');

    this.isConfigured = Boolean(this.cloudName && this.apiKey && this.apiSecret);

    if (this.isConfigured) {
      cloudinary.config({
        cloud_name: this.cloudName,
        api_key: this.apiKey,
        api_secret: this.apiSecret,
        secure: true,
      });
    }
  }

  async createPresignedUpload(dto: CreatePresignDto, actor: AuthUser) {
    const { cloudName, apiKey, apiSecret } = this.requireStorage();
    const rule = CATEGORY_RULES[dto.category];
    const mimeType = dto.mimeType.trim().toLowerCase();

    if (!rule.allowedMimeTypes.includes(mimeType)) {
      throw new BadRequestException(
        `Invalid MIME type for ${dto.category}. Allowed: ${rule.allowedMimeTypes.join(', ')}`,
      );
    }

    const isVideo = mimeType.startsWith('video/');
    const effectiveMaxBytes =
      isVideo && rule.maxVideoBytes ? rule.maxVideoBytes : rule.maxBytes;

    if (dto.sizeBytes > effectiveMaxBytes) {
      const limitMb = Math.round(effectiveMaxBytes / (1024 * 1024));
      throw new BadRequestException(
        `${isVideo ? 'Video' : 'File'} exceeds maximum allowed size (${limitMb} MB).`,
      );
    }

    const ext = MIME_EXTENSION_MAP[mimeType];
    const resourceType: CloudinaryResourceType =
      mimeType === 'application/pdf'
        ? 'raw'
        : isVideo
          ? 'video'
          : 'image';
    const deliveryType: CloudinaryDeliveryType = rule.isPublic ? 'upload' : 'authenticated';

    const now = new Date();
    const yearMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const baseId = `${rule.folder}/${actor.id}/${yearMonth}/${crypto.randomUUID()}`;
    const publicId = resourceType === 'raw' ? `${baseId}.${ext}` : baseId;

    const record = await this.prisma.mediaFile.create({
      data: {
        ownerUserId: actor.id,
        objectKey: publicId,
        publicUrl: null,
        originalFileName: dto.fileName.trim().slice(0, 200),
        mimeType,
        sizeBytes: dto.sizeBytes,
        category: dto.category,
        status: MediaStatus.PENDING,
        isPublic: rule.isPublic,
      },
    });

    const timestamp = Math.floor(Date.now() / 1000);
    const paramsToSign: Record<string, string | number> = {
      timestamp,
      public_id: publicId,
      type: deliveryType,
      overwrite: 'false',
      ...(resourceType === 'image'
        ? {
            allowed_formats: rule.allowedFormats
              .filter((f) => ['jpg', 'png', 'webp', 'gif'].includes(f))
              .join(','),
          }
        : resourceType === 'video'
          ? {
              allowed_formats: rule.allowedFormats
                .filter((f) => ['mp4', 'webm', 'mov'].includes(f))
                .join(','),
            }
          : {}),
    };

    const signature = cloudinary.utils.api_sign_request(paramsToSign, apiSecret);
    const uploadUrl = `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;

    return {
      fileId: record.id,
      provider: 'cloudinary',
      objectKey: publicId,
      uploadUrl,
      method: 'POST',
      resourceType,
      fields: {
        api_key: apiKey,
        signature,
        ...paramsToSign,
      },
      expiresInSeconds: 3600,
    };
  }

  async confirmUpload(fileId: string, actor: AuthUser) {
    this.requireStorage();

    const record = await this.prisma.mediaFile.findUnique({ where: { id: fileId } });
    if (!record || record.status === MediaStatus.DELETED) {
      throw new NotFoundException('Upload record not found.');
    }

    if (record.ownerUserId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only confirm your own uploads.');
    }

    if (record.status === MediaStatus.READY) {
      return record;
    }

    const { resourceType, deliveryType } = this.resolveAssetMeta(record);

    let resource: {
      bytes?: number;
      format?: string;
      secure_url?: string;
      duration?: number;
    };
    try {
      resource = (await cloudinary.api.resource(record.objectKey, {
        resource_type: resourceType,
        type: deliveryType,
      })) as {
        bytes?: number;
        format?: string;
        secure_url?: string;
        duration?: number;
      };
    } catch {
      throw new BadRequestException(
        'File not found on Cloudinary. Complete the direct upload before confirming.',
      );
    }

    const rule = CATEGORY_RULES[record.category];
    const actualSize = resource.bytes ?? record.sizeBytes;
    const rawFormat = (resource.format ?? '').toLowerCase();
    const normalizedFormat = rawFormat === 'jpeg' ? 'jpg' : rawFormat;

    const effectiveMaxBytes =
      resourceType === 'video' && rule.maxVideoBytes
        ? rule.maxVideoBytes
        : rule.maxBytes;

    const invalidSize = actualSize > effectiveMaxBytes;
    const invalidFormat =
      (resourceType === 'image' || resourceType === 'video') &&
      (!normalizedFormat || !rule.allowedFormats.includes(normalizedFormat));
    const invalidDuration =
      resourceType === 'video' &&
      rule.maxVideoDurationSec !== undefined &&
      typeof resource.duration === 'number' &&
      resource.duration > rule.maxVideoDurationSec + 2;

    if (invalidSize || invalidFormat || invalidDuration) {
      await cloudinary.uploader
        .destroy(record.objectKey, {
          resource_type: resourceType,
          type: deliveryType,
          invalidate: true,
        })
        .catch(() => undefined);

      await this.prisma.mediaFile.update({
        where: { id: fileId },
        data: { status: MediaStatus.DELETED },
      });

      if (invalidDuration) {
        throw new BadRequestException(
          `Video length exceeds the maximum allowed ${rule.maxVideoDurationSec} seconds and was removed.`,
        );
      }
      throw new BadRequestException(
        'Uploaded file failed size or format validation and was removed.',
      );
    }

    return this.prisma.mediaFile.update({
      where: { id: fileId },
      data: {
        status: MediaStatus.READY,
        sizeBytes: actualSize,
        publicUrl: record.isPublic ? (resource.secure_url ?? null) : null,
      },
    });
  }

  async getDownloadUrl(fileId: string, actor: AuthUser) {
    this.requireStorage();

    const record = await this.prisma.mediaFile.findUnique({ where: { id: fileId } });
    if (!record || record.status !== MediaStatus.READY) {
      throw new NotFoundException('File not found.');
    }

    if (!record.isPublic && record.ownerUserId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You do not have permission to access this file.');
    }

    if (record.isPublic && record.publicUrl) {
      return { url: record.publicUrl, expiresInSeconds: null };
    }

    const { resourceType, deliveryType } = this.resolveAssetMeta(record);
    const expiresInSeconds = 300;
    const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const format = resourceType === 'raw' ? '' : (MIME_EXTENSION_MAP[record.mimeType] ?? 'jpg');

    const url = cloudinary.utils.private_download_url(record.objectKey, format, {
      resource_type: resourceType,
      type: deliveryType,
      expires_at: expiresAt,
      attachment: true,
    });

    return { url, expiresInSeconds };
  }

  async listMyUploads(query: ListMyUploadsQueryDto, actor: AuthUser) {
    const { page, limit, category } = query;
    const where = {
      ownerUserId: actor.id,
      status: MediaStatus.READY,
      ...(category ? { category } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.mediaFile.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.mediaFile.count({ where }),
    ]);

    return {
      items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getSignedDownloadUrlTrusted(
    fileId: string,
    expiresInSeconds = 300,
  ): Promise<{ url: string; expiresInSeconds: number | null; fileName: string; mimeType: string }> {
    this.requireStorage();

    const record = await this.prisma.mediaFile.findUnique({ where: { id: fileId } });
    if (!record || record.status !== MediaStatus.READY) {
      throw new NotFoundException('File not found.');
    }

    if (record.isPublic && record.publicUrl) {
      return {
        url: record.publicUrl,
        expiresInSeconds: null,
        fileName: record.originalFileName,
        mimeType: record.mimeType,
      };
    }

    const { resourceType, deliveryType } = this.resolveAssetMeta(record);
    const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const format = resourceType === 'raw' ? '' : (MIME_EXTENSION_MAP[record.mimeType] ?? 'jpg');

    const url = cloudinary.utils.private_download_url(record.objectKey, format, {
      resource_type: resourceType,
      type: deliveryType,
      expires_at: expiresAt,
      attachment: true,
    });

    return {
      url,
      expiresInSeconds,
      fileName: record.originalFileName,
      mimeType: record.mimeType,
    };
  }

  async deleteUpload(fileId: string, actor: AuthUser) {
    this.requireStorage();

    const record = await this.prisma.mediaFile.findUnique({ where: { id: fileId } });
    if (!record || record.status === MediaStatus.DELETED) {
      throw new NotFoundException('File not found.');
    }

    if (record.ownerUserId !== actor.id && !this.isSuperAdmin(actor)) {
      throw new ForbiddenException('You can only delete your own uploads.');
    }

    const { resourceType, deliveryType } = this.resolveAssetMeta(record);

    await cloudinary.uploader
      .destroy(record.objectKey, {
        resource_type: resourceType,
        type: deliveryType,
        invalidate: true,
      })
      .catch(() => undefined);

    await this.prisma.mediaFile.update({
      where: { id: fileId },
      data: { status: MediaStatus.DELETED },
    });

    return { deleted: true, id: fileId };
  }

  private requireStorage(): { cloudName: string; apiKey: string; apiSecret: string } {
    if (!this.isConfigured || !this.cloudName || !this.apiKey || !this.apiSecret) {
      throw new ServiceUnavailableException(
        'Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in .env.',
      );
    }
    return {
      cloudName: this.cloudName,
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
    };
  }

  private resolveAssetMeta(record: { mimeType: string; isPublic: boolean }): {
    resourceType: CloudinaryResourceType;
    deliveryType: CloudinaryDeliveryType;
  } {
    const resourceType: CloudinaryResourceType =
      record.mimeType === 'application/pdf'
        ? 'raw'
        : record.mimeType.startsWith('video/')
          ? 'video'
          : 'image';
    return {
      resourceType,
      deliveryType: record.isPublic ? 'upload' : 'authenticated',
    };
  }

  private isSuperAdmin(actor: AuthUser): boolean {
    return actor.roles.some(
      (r) => r.role === RoleType.SUPER_ADMIN && r.scopeType === ScopeType.PLATFORM,
    );
  }
}
