-- AlterEnum
ALTER TYPE "JobApplicationStatus" ADD VALUE IF NOT EXISTS 'VIEWED' AFTER 'SUBMITTED';

-- AlterTable
ALTER TABLE "job_applications"
  ADD COLUMN IF NOT EXISTS "viewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "chatConversationId" UUID,
  ADD COLUMN IF NOT EXISTS "chatInitiatedAt" TIMESTAMP(3);
