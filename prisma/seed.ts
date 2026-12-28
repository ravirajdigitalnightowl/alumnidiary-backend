import 'dotenv/config';
import argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  AccountStatus,
  PrismaClient,
  RoleType,
  ScopeType,
} from '../src/generated/prisma/client.js';

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!,
});
const prisma = new PrismaClient({ adapter });

async function main() {
  const email = (process.env.SUPER_ADMIN_EMAIL || 'superadmin@alumnidiary.com').toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD || 'Admin@123456';
  const fullName = process.env.SUPER_ADMIN_NAME || 'Platform Super Admin';

  let user = await prisma.user.findUnique({ where: { email } });

  if (!user) {
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    user = await prisma.user.create({
      data: {
        fullName,
        email,
        passwordHash,
        accountStatus: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        profile: { create: {} },
        privacySettings: { create: {} },
      },
    });
    console.log(`Created Super Admin user: ${email}`);
  } else {
    console.log(`Super Admin user already exists: ${email}`);
  }

  const existingRole = await prisma.userRole.findFirst({
    where: {
      userId: user.id,
      role: RoleType.SUPER_ADMIN,
      scopeType: ScopeType.PLATFORM,
      scopeId: null,
    },
  });

  if (!existingRole) {
    await prisma.userRole.create({
      data: {
        userId: user.id,
        role: RoleType.SUPER_ADMIN,
        scopeType: ScopeType.PLATFORM,
        scopeId: null,
      },
    });
    console.log('Assigned SUPER_ADMIN role.');
  }
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
