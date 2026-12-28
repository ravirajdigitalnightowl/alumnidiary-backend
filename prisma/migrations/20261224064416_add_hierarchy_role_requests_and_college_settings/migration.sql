-- AlterTable
ALTER TABLE "colleges" ADD COLUMN     "ownerUserId" UUID,
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" UUID;

-- AlterTable
ALTER TABLE "education_records" ADD COLUMN     "remarks" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" UUID;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" UUID;

-- CreateTable
CREATE TABLE "role_requests" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "requestedRole" "RoleType" NOT NULL,
    "scopeType" "ScopeType" NOT NULL,
    "scopeId" UUID,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "documentUrl" TEXT,
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "remarks" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "role_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "college_settings" (
    "id" UUID NOT NULL,
    "collegeId" UUID NOT NULL,
    "canModeratorVerifyEducation" BOOLEAN NOT NULL DEFAULT false,
    "canModeratorPublishEvents" BOOLEAN NOT NULL DEFAULT true,
    "canModeratorPublishOfficial" BOOLEAN NOT NULL DEFAULT false,
    "requirePreModerationPosts" BOOLEAN NOT NULL DEFAULT false,
    "allowExternalJobs" BOOLEAN NOT NULL DEFAULT true,
    "allowExternalAds" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "college_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "role_requests_status_scopeType_scopeId_idx" ON "role_requests"("status", "scopeType", "scopeId");

-- CreateIndex
CREATE INDEX "role_requests_userId_status_idx" ON "role_requests"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "college_settings_collegeId_key" ON "college_settings"("collegeId");

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "colleges" ADD CONSTRAINT "colleges_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "colleges" ADD CONSTRAINT "colleges_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education_records" ADD CONSTRAINT "education_records_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_requests" ADD CONSTRAINT "role_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_requests" ADD CONSTRAINT "role_requests_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "college_settings" ADD CONSTRAINT "college_settings_collegeId_fkey" FOREIGN KEY ("collegeId") REFERENCES "colleges"("id") ON DELETE CASCADE ON UPDATE CASCADE;
