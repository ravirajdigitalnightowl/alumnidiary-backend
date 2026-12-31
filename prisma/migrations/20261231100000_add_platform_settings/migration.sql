-- CreateTable
CREATE TABLE IF NOT EXISTS "platform_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "publicColleges" BOOLEAN NOT NULL DEFAULT true,
    "publicJobs" BOOLEAN NOT NULL DEFAULT true,
    "publicEvents" BOOLEAN NOT NULL DEFAULT true,
    "publicArticles" BOOLEAN NOT NULL DEFAULT true,
    "publicFeed" BOOLEAN NOT NULL DEFAULT false,
    "publicDirectory" BOOLEAN NOT NULL DEFAULT false,
    "defaultEventBannerUrl" TEXT,
    "defaultArticleCoverUrl" TEXT,
    "defaultProfileCoverUrl" TEXT,
    "defaultCollegeCoverUrl" TEXT,
    "defaultCollegeLogoUrl" TEXT,
    "defaultCompanyLogoUrl" TEXT,
    "defaultUserAvatarUrl" TEXT,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey (idempotent)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'platform_settings_updatedById_fkey'
    ) THEN
        ALTER TABLE "platform_settings"
            ADD CONSTRAINT "platform_settings_updatedById_fkey"
            FOREIGN KEY ("updatedById") REFERENCES "users"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

-- Seed singleton default row
INSERT INTO "platform_settings" ("id")
VALUES ('default')
ON CONFLICT ("id") DO NOTHING;
