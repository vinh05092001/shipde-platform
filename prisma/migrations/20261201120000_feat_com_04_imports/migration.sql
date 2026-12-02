-- FEAT-COM-04 Slice A1a: branch CSV upload and validation.
--
-- Adds the imports and import_rows tables, and import_replay_keys, which binds a later
-- idempotency key to the import that already holds an identical file checksum.
-- Promotion columns arrive with Slice A1b.

-- CreateTable
CREATE TABLE "imports" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "template_type" VARCHAR(64) NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "file_hash" VARCHAR(64) NOT NULL,
    "mime_type" VARCHAR(128) NOT NULL,
    "storage_path" VARCHAR(512),
    "status" VARCHAR(32) NOT NULL DEFAULT 'UPLOADED',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "idempotency_key" VARCHAR(255),
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "valid_rows" INTEGER NOT NULL DEFAULT 0,
    "error_rows" INTEGER NOT NULL DEFAULT 0,
    "warning_rows" INTEGER NOT NULL DEFAULT 0,
    "control_totals" JSONB,
    "header_mapping" JSONB,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_replay_keys" (
    "merchant_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(255) NOT NULL,
    "import_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_replay_keys_pkey" PRIMARY KEY ("merchant_id","idempotency_key")
);

-- CreateTable
CREATE TABLE "import_rows" (
    "id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "raw_data" JSONB NOT NULL,
    "normalized_data" JSONB,
    "status" VARCHAR(32) NOT NULL,
    "scope_identifier" VARCHAR(64),
    "issues_json" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "imports_merchant_id_template_type_idx" ON "imports"("merchant_id", "template_type");

-- CreateIndex
CREATE INDEX "imports_merchant_id_file_hash_idx" ON "imports"("merchant_id", "file_hash");

-- CreateIndex
CREATE INDEX "imports_merchant_id_status_idx" ON "imports"("merchant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "imports_merchant_id_template_type_revision_key" ON "imports"("merchant_id", "template_type", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "imports_merchant_id_idempotency_key_key" ON "imports"("merchant_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "import_replay_keys_import_id_idx" ON "import_replay_keys"("import_id");

-- CreateIndex
CREATE INDEX "import_rows_import_id_status_idx" ON "import_rows"("import_id", "status");

-- CreateIndex
CREATE INDEX "import_rows_import_id_row_number_idx" ON "import_rows"("import_id", "row_number");

-- AddForeignKey
ALTER TABLE "imports" ADD CONSTRAINT "imports_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_replay_keys" ADD CONSTRAINT "import_replay_keys_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
