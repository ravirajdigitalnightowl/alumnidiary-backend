import 'dotenv/config';
import crypto from 'node:crypto';
import argon2 from 'argon2';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  AccountStatus,
  AdCampaignStatus,
  AdPlacement,
  ArticleCategory,
  ArticleStatus,
  BillingInterval,
  CompanyRecruiterRole,
  CompanySize,
  ConnectionStatus,
  EmploymentType,
  EventMode,
  EventStatus,
  JobStatus,
  OrganizationType,
  PlanAudience,
  PrismaClient,
  RoleType,
  ScopeType,
  VerificationStatus,
  VisibilityScope,
  WorkMode,
} from '../src/generated/prisma/client.js';

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required to run prisma/seed-demo.ts');
}

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const DEMO_PASSWORD = process.env.DEMO_SEED_PASSWORD || 'Demo@12345';

interface DemoUserSpec {
  key: 'superAdmin' | 'orgAdmin' | 'collegeAdmin' | 'moderator' | 'recruiter' | 'advertiser' | 'alumni';
  email: string;
  fullName: string;
  role: RoleType;
  scopeType: ScopeType;
  scopeKey?: 'org' | 'college';
}

const DEMO_USERS: DemoUserSpec[] = [
  {
    key: 'superAdmin',
    email: 'superadmin@alumnidiary.demo',
    fullName: 'Demo Super Admin',
    role: RoleType.SUPER_ADMIN,
    scopeType: ScopeType.PLATFORM,
  },
  {
    key: 'orgAdmin',
    email: 'orgadmin@alumnidiary.demo',
    fullName: 'Demo Org Admin',
    role: RoleType.ORG_ADMIN,
    scopeType: ScopeType.ORGANIZATION,
    scopeKey: 'org',
  },
  {
    key: 'collegeAdmin',
    email: 'collegeadmin@alumnidiary.demo',
    fullName: 'Demo College Admin',
    role: RoleType.COLLEGE_ADMIN,
    scopeType: ScopeType.COLLEGE,
    scopeKey: 'college',
  },
  {
    key: 'moderator',
    email: 'moderator@alumnidiary.demo',
    fullName: 'Demo Moderator',
    role: RoleType.MODERATOR,
    scopeType: ScopeType.COLLEGE,
    scopeKey: 'college',
  },
  {
    key: 'recruiter',
    email: 'recruiter@alumnidiary.demo',
    fullName: 'Demo Recruiter',
    role: RoleType.RECRUITER,
    scopeType: ScopeType.PLATFORM,
  },
  {
    key: 'advertiser',
    email: 'advertiser@alumnidiary.demo',
    fullName: 'Demo Advertiser',
    role: RoleType.ADVERTISER,
    scopeType: ScopeType.PLATFORM,
  },
  {
    key: 'alumni',
    email: 'alumni@alumnidiary.demo',
    fullName: 'Demo Alumni',
    role: RoleType.ALUMNI,
    scopeType: ScopeType.PLATFORM,
  },
];

async function ensureUserRole(
  userId: string,
  role: RoleType,
  scopeType: ScopeType,
  scopeId: string | null,
) {
  const existing = await prisma.userRole.findFirst({
    where: {
      userId,
      role,
      scopeType,
      scopeId,
    },
    select: { id: true },
  });

  if (!existing) {
    await prisma.userRole.create({
      data: {
        userId,
        role,
        scopeType,
        scopeId,
      },
    });
  }
}

async function main() {
  const passwordHash = await argon2.hash(DEMO_PASSWORD, {
    type: argon2.argon2id,
  });

  // 1. Seed 7 Demo Users + Profile + PrivacySettings
  const usersByKey = new Map<DemoUserSpec['key'], { id: string; email: string; fullName: string }>();

  for (const spec of DEMO_USERS) {
    const user = await prisma.user.upsert({
      where: { email: spec.email },
      update: {
        fullName: spec.fullName,
        passwordHash,
        accountStatus: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      create: {
        email: spec.email,
        fullName: spec.fullName,
        passwordHash,
        accountStatus: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
        profile: { create: {} },
        privacySettings: { create: {} },
      },
      select: { id: true, email: true, fullName: true },
    });

    await prisma.userProfile.upsert({
      where: { userId: user.id },
      update: {},
      create: { userId: user.id },
    });

    await prisma.userPrivacySettings.upsert({
      where: { userId: user.id },
      update: {},
      create: { userId: user.id },
    });

    usersByKey.set(spec.key, user);
  }

  const superAdmin = usersByKey.get('superAdmin')!;
  const orgAdmin = usersByKey.get('orgAdmin')!;
  const collegeAdmin = usersByKey.get('collegeAdmin')!;
  const moderator = usersByKey.get('moderator')!;
  const recruiter = usersByKey.get('recruiter')!;
  const advertiser = usersByKey.get('advertiser')!;
  const alumni = usersByKey.get('alumni')!;

  // 2. Organization (UNIVERSITY) + Verified College
  const orgSlug = 'demo-national-university';
  const organization = await prisma.organization.upsert({
    where: { slug: orgSlug },
    update: {
      name: 'Demo National University',
      type: OrganizationType.UNIVERSITY,
      ownerUserId: orgAdmin.id,
      verificationStatus: VerificationStatus.APPROVED,
    },
    create: {
      name: 'Demo National University',
      slug: orgSlug,
      type: OrganizationType.UNIVERSITY,
      ownerUserId: orgAdmin.id,
      website: 'https://university.alumnidiary.demo',
      description: 'Seeded university organization for AlumniDiary demos.',
      verificationStatus: VerificationStatus.APPROVED,
    },
  });

  const collegeSlug = 'demo-institute-of-technology';
  const college = await prisma.college.upsert({
    where: { slug: collegeSlug },
    update: {
      organizationId: organization.id,
      name: 'Demo Institute of Technology',
      verificationStatus: VerificationStatus.APPROVED,
      city: 'Noida',
      state: 'Uttar Pradesh',
      country: 'India',
    },
    create: {
      organizationId: organization.id,
      name: 'Demo Institute of Technology',
      slug: collegeSlug,
      institutionType: 'Engineering',
      establishmentYear: 2002,
      website: 'https://dit.alumnidiary.demo',
      description: 'Seeded verified engineering college.',
      address: 'Sector 62',
      city: 'Noida',
      state: 'Uttar Pradesh',
      country: 'India',
      verificationStatus: VerificationStatus.APPROVED,
    },
  });

  // 3. Scoped UserRole assignments
  for (const spec of DEMO_USERS) {
    const user = usersByKey.get(spec.key)!;
    const scopeId =
      spec.scopeKey === 'org'
        ? organization.id
        : spec.scopeKey === 'college'
          ? college.id
          : null;

    await ensureUserRole(user.id, spec.role, spec.scopeType, scopeId);
  }

  // 4. Department (CSE), Course (BTECH), Batch (2022 -> "2018-2022")
  const department = await prisma.department.upsert({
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

  const course = await prisma.course.upsert({
    where: {
      collegeId_name: {
        collegeId: college.id,
        name: 'BTECH',
      },
    },
    update: {
      departmentId: department.id,
      durationYrs: 4,
    },
    create: {
      collegeId: college.id,
      departmentId: department.id,
      name: 'BTECH',
      durationYrs: 4,
    },
  });

  const batch = await prisma.batch.upsert({
    where: {
      collegeId_graduationYear: {
        collegeId: college.id,
        graduationYear: 2022,
      },
    },
    update: { label: '2018-2022' },
    create: {
      collegeId: college.id,
      graduationYear: 2022,
      label: '2018-2022',
    },
  });

  // Verified EducationRecord for alumni so college/batch scoping works out of the box
  const existingEdu = await prisma.educationRecord.findFirst({
    where: {
      userId: alumni.id,
      collegeId: college.id,
      batchId: batch.id,
    },
    select: { id: true },
  });
  if (!existingEdu) {
    await prisma.educationRecord.create({
      data: {
        userId: alumni.id,
        collegeId: college.id,
        departmentId: department.id,
        courseId: course.id,
        batchId: batch.id,
        enrollmentNumber: 'DIT-2018-CSE-001',
        startYear: 2018,
        endYear: 2022,
        isCurrentStudent: false,
        verificationStatus: VerificationStatus.APPROVED,
      },
    });
  }

  // 5. Accepted Connection between alumni and collegeAdmin + Conversation
  await prisma.userConnection.upsert({
    where: {
      requesterId_addresseeId: {
        requesterId: alumni.id,
        addresseeId: collegeAdmin.id,
      },
    },
    update: { status: ConnectionStatus.ACCEPTED },
    create: {
      requesterId: alumni.id,
      addresseeId: collegeAdmin.id,
      status: ConnectionStatus.ACCEPTED,
    },
  });

  const [participantOneId, participantTwoId] =
    alumni.id < collegeAdmin.id ? [alumni.id, collegeAdmin.id] : [collegeAdmin.id, alumni.id];

  await prisma.conversation.upsert({
    where: {
      participantOneId_participantTwoId: {
        participantOneId,
        participantTwoId,
      },
    },
    update: {},
    create: {
      participantOneId,
      participantTwoId,
    },
  });

  // 6. Verified Company + OWNER link for recruiter + 1 OPEN GLOBAL Job
  const companySlug = 'demo-systems-pvt-ltd';
  const company = await prisma.company.upsert({
    where: { slug: companySlug },
    update: {
      name: 'Demo Systems Pvt. Ltd.',
      ownerUserId: recruiter.id,
      verificationStatus: VerificationStatus.APPROVED,
      verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      rejectionReason: null,
    },
    create: {
      name: 'Demo Systems Pvt. Ltd.',
      slug: companySlug,
      industry: 'Software & Cloud',
      companySize: CompanySize.MEDIUM_51_200,
      website: 'https://demosystems.alumnidiary.demo',
      description: 'Seeded verified company for recruiter and job demos.',
      headquarters: 'Noida, Uttar Pradesh',
      ownerUserId: recruiter.id,
      verificationStatus: VerificationStatus.APPROVED,
      verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  });

  await prisma.companyRecruiter.upsert({
    where: {
      companyId_userId: {
        companyId: company.id,
        userId: recruiter.id,
      },
    },
    update: {
      role: CompanyRecruiterRole.OWNER,
      isActive: true,
    },
    create: {
      companyId: company.id,
      userId: recruiter.id,
      role: CompanyRecruiterRole.OWNER,
      title: 'Founder & Talent Lead',
      isActive: true,
    },
  });

  const jobSlug = 'demo-full-stack-engineer-nodejs-react';
  await prisma.job.upsert({
    where: { slug: jobSlug },
    update: {
      companyId: company.id,
      postedByUserId: recruiter.id,
      status: JobStatus.OPEN,
      visibilityScope: VisibilityScope.GLOBAL,
    },
    create: {
      companyId: company.id,
      postedByUserId: recruiter.id,
      title: 'Full Stack Engineer (Node.js / React)',
      slug: jobSlug,
      description: 'Build full-stack web and mobile products using TypeScript, NestJS, PostgreSQL, and React.',
      requirements: '2+ years of full-stack development experience.',
      employmentType: EmploymentType.FULL_TIME,
      workMode: WorkMode.HYBRID,
      location: 'Noida, Uttar Pradesh',
      salaryMin: 800000,
      salaryMax: 1500000,
      salaryCurrency: 'INR',
      experienceMinYrs: 2,
      experienceMaxYrs: 5,
      skills: ['typescript', 'nestjs', 'postgresql', 'react'],
      openings: 2,
      allowInternalApply: true,
      visibilityScope: VisibilityScope.GLOBAL,
      status: JobStatus.OPEN,
      publishedAt: new Date('2026-01-10T00:00:00.000Z'),
    },
  });

  // 7. Published Event + Ticket Tier (INR 499 => 49900 paise)
  const eventTitle = 'Demo Annual Alumni Conclave 2027';
  let event = await prisma.event.findFirst({
    where: {
      organizerUserId: collegeAdmin.id,
      title: eventTitle,
    },
  });

  const eventStart = new Date('2027-03-15T10:00:00.000Z');
  const eventEnd = new Date('2027-03-15T17:00:00.000Z');

  if (!event) {
    event = await prisma.event.create({
      data: {
        organizerUserId: collegeAdmin.id,
        organizationId: organization.id,
        title: eventTitle,
        description: 'Seeded published reunion and networking event with paid ticket tier.',
        eventMode: EventMode.HYBRID,
        venue: 'Main Auditorium, Demo Institute of Technology',
        startDatetime: eventStart,
        endDatetime: eventEnd,
        capacity: 300,
        visibilityScope: VisibilityScope.GLOBAL,
        status: EventStatus.PUBLISHED,
        isPaid: true,
        targets: {
          create: { collegeId: college.id },
        },
      },
    });
  } else {
    event = await prisma.event.update({
      where: { id: event.id },
      data: {
        status: EventStatus.PUBLISHED,
        isPaid: true,
        visibilityScope: VisibilityScope.GLOBAL,
      },
    });
  }

  const tierName = 'Standard Alumni Pass';
  const existingTier = await prisma.eventTicketTier.findFirst({
    where: { eventId: event.id, name: tierName },
  });

  if (!existingTier) {
    await prisma.eventTicketTier.create({
      data: {
        eventId: event.id,
        name: tierName,
        description: 'Includes conclave entry and networking dinner.',
        priceMinor: 49900,
        currency: 'INR',
        quantity: 200,
        maxPerUser: 4,
        isActive: true,
        sortOrder: 1,
      },
    });
  } else {
    await prisma.eventTicketTier.update({
      where: { id: existingTier.id },
      data: {
        priceMinor: 49900,
        currency: 'INR',
        isActive: true,
      },
    });
  }

  // 8. Active SubscriptionPlan (INDIVIDUAL, MONTHLY)
  await prisma.subscriptionPlan.upsert({
    where: { code: 'INDIVIDUAL_MONTHLY_PRO' },
    update: {
      audience: PlanAudience.INDIVIDUAL,
      billingInterval: BillingInterval.MONTHLY,
      priceMinor: 29900,
      currency: 'INR',
      isActive: true,
    },
    create: {
      code: 'INDIVIDUAL_MONTHLY_PRO',
      name: 'Alumni Pro Monthly',
      description: 'Monthly individual subscription plan for alumni networking perks.',
      audience: PlanAudience.INDIVIDUAL,
      billingInterval: BillingInterval.MONTHLY,
      priceMinor: 29900,
      currency: 'INR',
      trialDays: 0,
      isActive: true,
      sortOrder: 1,
    },
  });

  // 9. Published GLOBAL Article by alumni
  const articleSlug = 'how-alumni-communities-scale-mentorship';
  await prisma.article.upsert({
    where: { slug: articleSlug },
    update: {
      authorId: alumni.id,
      title: 'How Alumni Communities Scale Mentorship',
      visibilityScope: VisibilityScope.GLOBAL,
      status: ArticleStatus.PUBLISHED,
      publishedAt: new Date('2026-02-01T00:00:00.000Z'),
    },
    create: {
      authorId: alumni.id,
      title: 'How Alumni Communities Scale Mentorship',
      slug: articleSlug,
      excerpt: 'Practical notes on connecting graduates, students, and hiring teams.',
      content:
        'Strong alumni networks turn graduation years into lifelong career accelerators. Structured chapters, verified batches, and active mentorship loops keep members engaged long after convocation.',
      category: ArticleCategory.ALUMNI_STORY,
      tags: ['alumni', 'mentorship', 'community'],
      readingTimeMinutes: 2,
      visibilityScope: VisibilityScope.GLOBAL,
      status: ArticleStatus.PUBLISHED,
      publishedAt: new Date('2026-02-01T00:00:00.000Z'),
      seoTitle: 'How Alumni Communities Scale Mentorship | AlumniDiary',
      seoDescription: 'Practical notes on connecting graduates, students, and hiring teams.',
    },
  });

  // 10. DRAFT AdCampaign by advertiser
  const campaignTitle = 'Demo Q1 Campus Hiring Spotlight';
  const existingCampaign = await prisma.adCampaign.findFirst({
    where: {
      advertiserUserId: advertiser.id,
      title: campaignTitle,
    },
  });

  const campaignStart = new Date('2027-04-01T00:00:00.000Z');
  const campaignEnd = new Date('2027-04-30T23:59:59.000Z');
  const campaignChecksum = crypto
    .createHash('sha256')
    .update(`${advertiser.id}:${campaignTitle}`)
    .digest('hex')
    .slice(0, 8);

  if (!existingCampaign) {
    await prisma.adCampaign.create({
      data: {
        advertiserUserId: advertiser.id,
        companyId: company.id,
        title: campaignTitle,
        headline: `Hire Verified Graduates (${campaignChecksum})`,
        description: 'Seeded draft ad campaign for advertiser dashboard testing.',
        targetUrl: 'https://alumnidiary.demo/jobs',
        ctaText: 'View Roles',
        placement: AdPlacement.FEED_SPONSORED,
        visibilityScope: VisibilityScope.GLOBAL,
        budgetMinor: 500000,
        currency: 'INR',
        startDate: campaignStart,
        endDate: campaignEnd,
        status: AdCampaignStatus.DRAFT,
      },
    });
  }

  // 11. Summary table
  const summaryRows = DEMO_USERS.map((spec) => ({
    role: spec.role,
    scope: spec.scopeType,
    email: spec.email,
  }));

  console.table(summaryRows);
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });



  //Demo@12345 password savi ka