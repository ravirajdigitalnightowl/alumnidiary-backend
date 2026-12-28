/**
 * Idempotent standalone Single-College seed script for AlumniDiary (Prisma 7).
 *
 * Run after prisma migrate:
 *   npx tsx prisma/seed-single-college.ts
 */
import 'dotenv/config';
import argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  AccountStatus,
  PrismaClient,
  RoleType,
  ScopeType,
  VerificationStatus,
} from '../src/generated/prisma/client.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is not set in environment.');
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

const COLLEGE_SLUG = (process.env.DEFAULT_COLLEGE_SLUG || 'demo-college')
  .trim()
  .toLowerCase();
const COLLEGE_NAME =
  process.env.SEED_COLLEGE_NAME?.trim() || 'Demo College of Engineering';
const COLLEGE_CITY = process.env.SEED_COLLEGE_CITY?.trim() || 'Noida';
const COLLEGE_STATE = process.env.SEED_COLLEGE_STATE?.trim() || 'Uttar Pradesh';

const ADMIN_EMAIL = (process.env.SEED_ADMIN_EMAIL || 'admin@college.local')
  .trim()
  .toLowerCase();
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'Admin@12345';

async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, { type: argon2.argon2id });
}

async function ensureRole(
  userId: string,
  role: RoleType,
  scopeType: ScopeType,
  scopeId: string | null,
) {
  const existing = await prisma.userRole.findFirst({
    where: { userId, role, scopeType, scopeId },
    select: { id: true },
  });
  if (!existing) {
    await prisma.userRole.create({
      data: { userId, role, scopeType, scopeId },
    });
  }
}

async function ensureUser(input: {
  email: string;
  fullName: string;
  passwordHash: string;
  headline: string;
}) {
  const user = await prisma.user.upsert({
    where: { email: input.email },
    update: {
      fullName: input.fullName,
      accountStatus: AccountStatus.ACTIVE,
    },
    create: {
      email: input.email,
      fullName: input.fullName,
      passwordHash: input.passwordHash,
      accountStatus: AccountStatus.ACTIVE,
      emailVerifiedAt: new Date(),
    },
  });

  await prisma.userProfile.upsert({
    where: { userId: user.id },
    update: { headline: input.headline },
    create: { userId: user.id, headline: input.headline },
  });

  await prisma.userPrivacySettings.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id },
  });

  return user;
}

async function ensureEducation(input: {
  userId: string;
  collegeId: string;
  departmentId: string;
  courseId: string;
  batchId: string;
  enrollmentNumber: string;
  startYear: number;
  endYear: number;
  isCurrentStudent: boolean;
  verificationStatus: VerificationStatus;
}) {
  const existing = await prisma.educationRecord.findFirst({
    where: {
      userId: input.userId,
      collegeId: input.collegeId,
      enrollmentNumber: input.enrollmentNumber,
    },
    select: { id: true },
  });

  if (!existing) {
    await prisma.educationRecord.create({ data: input });
  }
}

async function main() {
  const passwordHash = await hashPassword(ADMIN_PASSWORD);

  const adminUser = await ensureUser({
    email: ADMIN_EMAIL,
    fullName: 'College Administrator',
    passwordHash,
    headline: `College Admin at ${COLLEGE_NAME}`,
  });

  const college = await prisma.college.upsert({
    where: { slug: COLLEGE_SLUG },
    update: {
      name: COLLEGE_NAME,
      city: COLLEGE_CITY,
      state: COLLEGE_STATE,
      verificationStatus: VerificationStatus.APPROVED,
      ownerUserId: adminUser.id,
      reviewedAt: new Date(),
    },
    create: {
      name: COLLEGE_NAME,
      slug: COLLEGE_SLUG,
      organizationId: null,
      institutionType: 'Engineering',
      establishmentYear: 2005,
      city: COLLEGE_CITY,
      state: COLLEGE_STATE,
      country: 'India',
      verificationStatus: VerificationStatus.APPROVED,
      ownerUserId: adminUser.id,
      reviewedAt: new Date(),
    },
  });

  await prisma.collegeSettings.upsert({
    where: { collegeId: college.id },
    update: {},
    create: {
      collegeId: college.id,
      canModeratorVerifyEducation: false,
      canModeratorPublishEvents: true,
      canModeratorPublishOfficial: false,
      requirePreModerationPosts: false,
      allowExternalJobs: true,
      allowExternalAds: true,
    },
  });

  const cseDept = await prisma.department.upsert({
    where: {
      collegeId_name: {
        collegeId: college.id,
        name: 'Computer Science and Engineering',
      },
    },
    update: { code: 'CSE' },
    create: {
      collegeId: college.id,
      name: 'Computer Science and Engineering',
      code: 'CSE',
    },
  });

  await prisma.department.upsert({
    where: {
      collegeId_name: {
        collegeId: college.id,
        name: 'Electronics and Communication',
      },
    },
    update: { code: 'ECE' },
    create: {
      collegeId: college.id,
      name: 'Electronics and Communication',
      code: 'ECE',
    },
  });

  const btechCse = await prisma.course.upsert({
    where: {
      collegeId_name: {
        collegeId: college.id,
        name: 'B.Tech Computer Science',
      },
    },
    update: { departmentId: cseDept.id, durationYrs: 4 },
    create: {
      collegeId: college.id,
      departmentId: cseDept.id,
      name: 'B.Tech Computer Science',
      durationYrs: 4,
    },
  });

  const batch2022 = await prisma.batch.upsert({
    where: {
      collegeId_graduationYear: { collegeId: college.id, graduationYear: 2022 },
    },
    update: { label: 'Class of 2022' },
    create: {
      collegeId: college.id,
      graduationYear: 2022,
      label: 'Class of 2022',
    },
  });

  const batch2026 = await prisma.batch.upsert({
    where: {
      collegeId_graduationYear: { collegeId: college.id, graduationYear: 2026 },
    },
    update: { label: 'Class of 2026' },
    create: {
      collegeId: college.id,
      graduationYear: 2026,
      label: 'Class of 2026',
    },
  });

  await ensureRole(adminUser.id, RoleType.COLLEGE_ADMIN, ScopeType.COLLEGE, college.id);

  const modUser = await ensureUser({
    email: 'moderator@college.local',
    fullName: 'College Moderator',
    passwordHash,
    headline: `Moderator at ${COLLEGE_NAME}`,
  });
  await ensureRole(modUser.id, RoleType.MODERATOR, ScopeType.COLLEGE, college.id);

  const alumniUser = await ensureUser({
    email: 'alumni@college.local',
    fullName: 'Verified Alumni',
    passwordHash,
    headline: 'Software Engineer | Class of 2022',
  });
  await ensureRole(alumniUser.id, RoleType.ALUMNI, ScopeType.PLATFORM, null);
  await ensureEducation({
    userId: alumniUser.id,
    collegeId: college.id,
    departmentId: cseDept.id,
    courseId: btechCse.id,
    batchId: batch2022.id,
    enrollmentNumber: 'CSE2018001',
    startYear: 2018,
    endYear: 2022,
    isCurrentStudent: false,
    verificationStatus: VerificationStatus.APPROVED,
  });

  const studentUser = await ensureUser({
    email: 'student@college.local',
    fullName: 'Pending Student',
    passwordHash,
    headline: 'B.Tech CSE Student | Class of 2026',
  });
  await ensureRole(studentUser.id, RoleType.STUDENT, ScopeType.PLATFORM, null);
  await ensureEducation({
    userId: studentUser.id,
    collegeId: college.id,
    departmentId: cseDept.id,
    courseId: btechCse.id,
    batchId: batch2026.id,
    enrollmentNumber: 'CSE2022042',
    startYear: 2022,
    endYear: 2026,
    isCurrentStudent: true,
    verificationStatus: VerificationStatus.PENDING,
  });

  console.log('Single-college seed complete!');
  console.log('APP_MODE=SINGLE_COLLEGE');
  console.log(`DEFAULT_COLLEGE_ID=${college.id}`);
  console.log(`DEFAULT_COLLEGE_SLUG=${college.slug}`);
  console.log('Seeded accounts (all share SEED_ADMIN_PASSWORD):');
  console.log(`  COLLEGE_ADMIN : ${ADMIN_EMAIL}`);
  console.log('  MODERATOR     : moderator@college.local');
  console.log('  ALUMNI (ok)   : alumni@college.local');
  console.log('  STUDENT (pend): student@college.local');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
