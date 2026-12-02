ALTER TABLE "imports"
  ADD COLUMN "promoted_at" TIMESTAMPTZ,
  ADD COLUMN "promoted_by_user_id" UUID;

ALTER TABLE "branches"
  ADD COLUMN "contact_name" TEXT,
  ADD COLUMN "contact_phone" VARCHAR(32),
  ADD COLUMN "address_line" TEXT,
  ADD COLUMN "ward" TEXT,
  ADD COLUMN "district" TEXT,
  ADD COLUMN "city" TEXT;
