-- FEAT-SRC-02 Slice A3: lineage of orders ingested from the rows of a stored raw file. Additive only.
-- AlterTable
ALTER TABLE "order_ingestions" ADD COLUMN "raw_source_file_id" UUID,
ADD COLUMN "raw_source_file_sha256" CHAR(64),
ADD COLUMN "source_row" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "raw_source_files_id_merchant_id_key" ON "raw_source_files"("id", "merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_ingestions_raw_source_file_id_source_row_key" ON "order_ingestions"("raw_source_file_id", "source_row");

-- AddForeignKey
-- The composite key keeps a lineage row's file in its order's shop; no cascade, so a lineage row never
-- points at a missing file (raw files are deleted only on the approved purge path, FEAT-IMP-01 D8).
ALTER TABLE "order_ingestions" ADD CONSTRAINT "order_ingestions_raw_source_file_fkey" FOREIGN KEY ("raw_source_file_id", "merchant_id") REFERENCES "raw_source_files"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- D11, D12: FILE rows name their file, its checksum (the revision) and their data-record number;
-- API rows name none. IS NOT NULL is explicit because a CHECK passes on NULL.
ALTER TABLE "order_ingestions" DROP CONSTRAINT "order_ingestions_channel_check";
ALTER TABLE "order_ingestions" ADD CONSTRAINT "order_ingestions_channel_check"
  CHECK ("channel" IN ('API', 'FILE'));
ALTER TABLE "order_ingestions" ADD CONSTRAINT "order_ingestions_file_lineage_check" CHECK (
  ("channel" = 'API' AND "raw_source_file_id" IS NULL AND "raw_source_file_sha256" IS NULL
    AND "source_row" IS NULL)
  OR ("channel" = 'FILE' AND "raw_source_file_id" IS NOT NULL
    AND "raw_source_file_sha256" IS NOT NULL AND "raw_source_file_sha256" ~ '^[0-9a-f]{64}$'
    AND "source_row" IS NOT NULL AND "source_row" BETWEEN 1 AND 50000)
);

-- D14: order files join the closed raw source types (FEAT-IMP-01 D3).
ALTER TABLE "raw_source_files" DROP CONSTRAINT "raw_source_files_source_type_check";
ALTER TABLE "raw_source_files" ADD CONSTRAINT "raw_source_files_source_type_check"
  CHECK ("source_type" IN ('CARRIER_STATEMENT', 'BANK_STATEMENT', 'SOURCE_ORDER'));
