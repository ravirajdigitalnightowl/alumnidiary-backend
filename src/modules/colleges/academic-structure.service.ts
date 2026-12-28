import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { HierarchyScopeService } from '../../common/hierarchy/hierarchy-scope.service.js';
import {
  CreateAcademicBatchDto,
  CreateAcademicCourseDto,
  CreateAcademicDepartmentDto,
  ListAcademicStructureQueryDto,
  UpdateAcademicBatchDto,
  UpdateAcademicCourseDto,
  UpdateAcademicDepartmentDto,
} from './dto/academic-structure.dto.js';

@Injectable()
export class AcademicStructureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly hierarchyScope: HierarchyScopeService,
  ) {}

  async getAcademicStructure(
    collegeId: string,
    query: ListAcademicStructureQueryDto,
  ) {
    const college = await this.prisma.college.findUnique({
      where: { id: collegeId },
      select: { id: true, name: true },
    });
    if (!college) {
      throw new NotFoundException('College not found.');
    }

    const activeFilter = query.activeOnly ? { isActive: true } : {};

    const [departments, courses, batches] = await Promise.all([
      this.prisma.department.findMany({
        where: { collegeId, ...activeFilter },
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        include: {
          _count: {
            select: {
              courses: true,
              educationRecords: true,
            },
          },
        },
      }),
      this.prisma.course.findMany({
        where: {
          collegeId,
          ...activeFilter,
          ...(query.activeOnly
            ? {
                OR: [
                  { departmentId: null },
                  { department: { isActive: true } },
                ],
              }
            : {}),
        },
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        include: {
          department: {
            select: { id: true, name: true, code: true, isActive: true },
          },
          _count: {
            select: { educationRecords: true },
          },
        },
      }),
      this.prisma.batch.findMany({
        where: { collegeId, ...activeFilter },
        orderBy: [{ isActive: 'desc' }, { graduationYear: 'desc' }],
        include: {
          _count: {
            select: { educationRecords: true },
          },
        },
      }),
    ]);

    return {
      collegeId: college.id,
      collegeName: college.name,
      departments,
      courses,
      batches,
    };
  }

  // ==================== DEPARTMENTS ====================

  async createDepartment(
    collegeId: string,
    dto: CreateAcademicDepartmentDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.assertCanManageCollege(collegeId, actor);

    try {
      const created = await this.prisma.department.create({
        data: {
          collegeId,
          name: dto.name.trim(),
          code: dto.code?.trim() ?? null,
          isActive: dto.isActive ?? true,
        },
        include: {
          _count: { select: { courses: true, educationRecords: true } },
        },
      });

      await this.auditService.log({
        actorUserId: actor.id,
        action: 'DEPARTMENT_CREATED',
        entityType: 'Department',
        entityId: created.id,
        metadata: { collegeId, name: created.name, code: created.code },
        ipAddress,
      });

      return created;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A department with this name already exists in this college.');
      }
      throw err;
    }
  }

  async updateDepartment(
    collegeId: string,
    departmentId: string,
    dto: UpdateAcademicDepartmentDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.assertCanManageCollege(collegeId, actor);

    const existing = await this.prisma.department.findFirst({
      where: { id: departmentId, collegeId },
      select: { id: true, name: true, code: true, isActive: true },
    });
    if (!existing) {
      throw new NotFoundException('Department not found in this college.');
    }

    try {
      const updated = await this.prisma.department.update({
        where: { id: departmentId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.code !== undefined ? { code: dto.code } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        include: {
          _count: { select: { courses: true, educationRecords: true } },
        },
      });

      await this.auditService.log({
        actorUserId: actor.id,
        action: 'DEPARTMENT_UPDATED',
        entityType: 'Department',
        entityId: departmentId,
        metadata: {
          collegeId,
          previous: existing,
          updated: {
            name: updated.name,
            code: updated.code,
            isActive: updated.isActive,
          },
        },
        ipAddress,
      });

      return updated;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Another department with this name already exists in this college.');
      }
      throw err;
    }
  }

  // ==================== COURSES ====================

  async createCourse(
    collegeId: string,
    dto: CreateAcademicCourseDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.assertCanManageCollege(collegeId, actor);

    if (dto.departmentId) {
      await this.assertDepartmentBelongsToCollege(collegeId, dto.departmentId);
    }

    try {
      const created = await this.prisma.course.create({
        data: {
          collegeId,
          name: dto.name.trim(),
          durationYrs: dto.durationYrs ?? null,
          departmentId: dto.departmentId ?? null,
          isActive: dto.isActive ?? true,
        },
        include: {
          department: {
            select: { id: true, name: true, code: true, isActive: true },
          },
          _count: { select: { educationRecords: true } },
        },
      });

      await this.auditService.log({
        actorUserId: actor.id,
        action: 'COURSE_CREATED',
        entityType: 'Course',
        entityId: created.id,
        metadata: {
          collegeId,
          name: created.name,
          departmentId: created.departmentId,
        },
        ipAddress,
      });

      return created;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A course with this name already exists in this college.');
      }
      throw err;
    }
  }

  async updateCourse(
    collegeId: string,
    courseId: string,
    dto: UpdateAcademicCourseDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.assertCanManageCollege(collegeId, actor);

    const existing = await this.prisma.course.findFirst({
      where: { id: courseId, collegeId },
      select: {
        id: true,
        name: true,
        durationYrs: true,
        departmentId: true,
        isActive: true,
      },
    });
    if (!existing) {
      throw new NotFoundException('Course not found in this college.');
    }

    if (dto.departmentId) {
      await this.assertDepartmentBelongsToCollege(collegeId, dto.departmentId);
    }

    try {
      const updated = await this.prisma.course.update({
        where: { id: courseId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.durationYrs !== undefined ? { durationYrs: dto.durationYrs } : {}),
          ...(dto.departmentId !== undefined ? { departmentId: dto.departmentId } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        include: {
          department: {
            select: { id: true, name: true, code: true, isActive: true },
          },
          _count: { select: { educationRecords: true } },
        },
      });

      await this.auditService.log({
        actorUserId: actor.id,
        action: 'COURSE_UPDATED',
        entityType: 'Course',
        entityId: courseId,
        metadata: {
          collegeId,
          previous: existing,
          updated: {
            name: updated.name,
            durationYrs: updated.durationYrs,
            departmentId: updated.departmentId,
            isActive: updated.isActive,
          },
        },
        ipAddress,
      });

      return updated;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Another course with this name already exists in this college.');
      }
      throw err;
    }
  }

  // ==================== BATCHES ====================

  async createBatch(
    collegeId: string,
    dto: CreateAcademicBatchDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.assertCanManageCollege(collegeId, actor);

    try {
      const created = await this.prisma.batch.create({
        data: {
          collegeId,
          graduationYear: dto.graduationYear,
          label: dto.label?.trim() ?? null,
          isActive: dto.isActive ?? true,
        },
        include: {
          _count: { select: { educationRecords: true } },
        },
      });

      await this.auditService.log({
        actorUserId: actor.id,
        action: 'BATCH_CREATED',
        entityType: 'Batch',
        entityId: created.id,
        metadata: {
          collegeId,
          graduationYear: created.graduationYear,
          label: created.label,
        },
        ipAddress,
      });

      return created;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A batch for this graduation year already exists in this college.');
      }
      throw err;
    }
  }

  async updateBatch(
    collegeId: string,
    batchId: string,
    dto: UpdateAcademicBatchDto,
    actor: AuthUser,
    ipAddress?: string,
  ) {
    await this.assertCanManageCollege(collegeId, actor);

    const existing = await this.prisma.batch.findFirst({
      where: { id: batchId, collegeId },
      select: { id: true, graduationYear: true, label: true, isActive: true },
    });
    if (!existing) {
      throw new NotFoundException('Batch not found in this college.');
    }

    try {
      const updated = await this.prisma.batch.update({
        where: { id: batchId },
        data: {
          ...(dto.graduationYear !== undefined
            ? { graduationYear: dto.graduationYear }
            : {}),
          ...(dto.label !== undefined ? { label: dto.label } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        include: {
          _count: { select: { educationRecords: true } },
        },
      });

      await this.auditService.log({
        actorUserId: actor.id,
        action: 'BATCH_UPDATED',
        entityType: 'Batch',
        entityId: batchId,
        metadata: {
          collegeId,
          previous: existing,
          updated: {
            graduationYear: updated.graduationYear,
            label: updated.label,
            isActive: updated.isActive,
          },
        },
        ipAddress,
      });

      return updated;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Another batch for this graduation year already exists in this college.');
      }
      throw err;
    }
  }

  // ==================== HELPERS ====================

  private async assertCanManageCollege(collegeId: string, actor: AuthUser) {
    const college = await this.prisma.college.findUnique({
      where: { id: collegeId },
      select: { id: true },
    });
    if (!college) {
      throw new NotFoundException('College not found.');
    }

    const ctx = await this.hierarchyScope.buildViewerContext(actor);
    if (ctx.isSuperAdmin || ctx.adminCollegeIds.has(collegeId)) {
      return;
    }

    throw new ForbiddenException(
      'You do not have permission to manage academic structure for this college.',
    );
  }

  private async assertDepartmentBelongsToCollege(
    collegeId: string,
    departmentId: string,
  ) {
    const dept = await this.prisma.department.findFirst({
      where: { id: departmentId, collegeId },
      select: { id: true },
    });
    if (!dept) {
      throw new BadRequestException(
        'Selected department does not belong to this college.',
      );
    }
  }
}
