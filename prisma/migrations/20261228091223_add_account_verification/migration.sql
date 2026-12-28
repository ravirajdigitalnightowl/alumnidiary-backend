-- AlterTable
ALTER TABLE "education_records" ADD COLUMN     "documentUrl" TEXT;

-- CreateTable
CREATE TABLE "account_verifications" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "primaryRole" "RoleType" NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "details" JSONB,
    "documentUrl" TEXT,
    "flaggedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "remarks" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resubmittedAt" TIMESTAMP(3),
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "account_verifications_userId_key" ON "account_verifications"("userId");

-- CreateIndex
CREATE INDEX "account_verifications_status_primaryRole_idx" ON "account_verifications"("status", "primaryRole");

-- CreateIndex
CREATE INDEX "account_verifications_reviewedAt_idx" ON "account_verifications"("reviewedAt");

-- AddForeignKey
ALTER TABLE "account_verifications" ADD CONSTRAINT "account_verifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_verifications" ADD CONSTRAINT "account_verifications_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
