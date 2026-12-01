CREATE TABLE "attachments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "file_name" VARCHAR(255) NOT NULL,
    "file_size" BIGINT NOT NULL,
    "mime_type" VARCHAR(128) NOT NULL,
    "checksum_sha256" VARCHAR(64) NOT NULL,
    "storage_key" VARCHAR(512) NOT NULL,
    "storage_bucket" VARCHAR(128) NOT NULL,
    "entity_type" VARCHAR(64) NOT NULL,
    "entity_id" VARCHAR(255) NOT NULL,
    "branch_id" VARCHAR(128),
    "warehouse_id" VARCHAR(128),
    "uploaded_by" VARCHAR(255) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "retention_days" INTEGER,
    "expires_at" TIMESTAMPTZ,
    "metadata" JSONB,
    "deleted_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "attachments_merchant_id_entity_type_entity_id_idx" ON "attachments"("merchant_id", "entity_type", "entity_id");

CREATE TABLE "attachment_orphan_cleanups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "storage_key" VARCHAR(512) NOT NULL,
    "storage_bucket" VARCHAR(128) NOT NULL,
    "reason" VARCHAR(64) NOT NULL DEFAULT 'UPLOAD_ROLLBACK',
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "idempotency_key" VARCHAR(128),
    "request_hash" CHAR(64),
    "result" JSONB,
    "error_code" VARCHAR(64),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "correlation_id" VARCHAR(128),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachment_orphan_cleanups_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "attachment_orphan_cleanups_merchant_id_idempotency_key_key"
    ON "attachment_orphan_cleanups" ("merchant_id", "idempotency_key");
