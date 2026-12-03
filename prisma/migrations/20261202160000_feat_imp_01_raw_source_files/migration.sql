-- FEAT-IMP-01 A1: immutable raw statement files (SourceFile). Additive only.
-- CreateTable
CREATE TABLE "raw_source_files" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "source_type" VARCHAR(32) NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(128) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "storage_path" VARCHAR(512) NOT NULL,
    "uploaded_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "raw_source_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "raw_source_files_merchant_id_created_at_id_idx" ON "raw_source_files"("merchant_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "raw_source_files_merchant_id_source_type_sha256_key" ON "raw_source_files"("merchant_id", "source_type", "sha256");

-- AddForeignKey
ALTER TABLE "raw_source_files" ADD CONSTRAINT "raw_source_files_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Closed source types, positive size and lower-case hex SHA-256 (FEAT-IMP-01 D3, D4).
ALTER TABLE "raw_source_files" ADD CONSTRAINT "raw_source_files_source_type_check"
  CHECK ("source_type" IN ('CARRIER_STATEMENT', 'BANK_STATEMENT'));
ALTER TABLE "raw_source_files" ADD CONSTRAINT "raw_source_files_size_bytes_check"
  CHECK ("size_bytes" > 0);
ALTER TABLE "raw_source_files" ADD CONSTRAINT "raw_source_files_sha256_check"
  CHECK ("sha256" ~ '^[0-9a-f]{64}$');

-- Raw evidence is never rewritten (ADR-007, FEAT-IMP-01 D8). Content columns cannot change, and a
-- row is deleted only inside a transaction that set shipde.raw_import_purge = 'on' (approved
-- retention/tenant purge). The API never sets the flag.
CREATE OR REPLACE FUNCTION raw_source_files_immutable() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF current_setting('shipde.raw_import_purge', true) IS DISTINCT FROM 'on' THEN
            RAISE EXCEPTION 'raw_source_files is immutable: delete requires the approved purge path'
                USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN OLD;
    END IF;
    IF (NEW."id", NEW."merchant_id", NEW."source_type", NEW."file_name", NEW."content_type",
        NEW."size_bytes", NEW."sha256", NEW."storage_path", NEW."uploaded_by_user_id",
        NEW."created_at")
       IS DISTINCT FROM
       (OLD."id", OLD."merchant_id", OLD."source_type", OLD."file_name", OLD."content_type",
        OLD."size_bytes", OLD."sha256", OLD."storage_path", OLD."uploaded_by_user_id",
        OLD."created_at") THEN
        RAISE EXCEPTION 'raw_source_files is immutable: content columns cannot change'
            USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "raw_source_files_immutable"
BEFORE UPDATE OR DELETE ON "raw_source_files"
FOR EACH ROW EXECUTE FUNCTION raw_source_files_immutable();
