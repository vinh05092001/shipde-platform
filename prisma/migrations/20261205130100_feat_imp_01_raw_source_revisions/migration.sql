-- FEAT-IMP-01 A3: append-only supersede links between raw statement files (D14). Additive only.
-- CreateTable
CREATE TABLE "raw_source_file_revisions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "source_type" VARCHAR(32) NOT NULL,
    "lineage_id" UUID NOT NULL,
    "raw_source_file_id" UUID NOT NULL,
    "supersedes_raw_source_file_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "linked_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "raw_source_file_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "raw_source_file_revisions_raw_source_file_id_key" ON "raw_source_file_revisions"("raw_source_file_id");

-- CreateIndex
CREATE UNIQUE INDEX "raw_source_file_revisions_supersedes_raw_source_file_id_key" ON "raw_source_file_revisions"("supersedes_raw_source_file_id");

-- CreateIndex
CREATE UNIQUE INDEX "raw_source_file_revisions_lineage_id_revision_key" ON "raw_source_file_revisions"("lineage_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "raw_source_files_id_merchant_id_source_type_key" ON "raw_source_files"("id", "merchant_id", "source_type");

-- AddForeignKey
ALTER TABLE "raw_source_file_revisions" ADD CONSTRAINT "raw_source_file_revisions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "raw_source_file_revisions" ADD CONSTRAINT "raw_source_file_revisions_file_fkey" FOREIGN KEY ("raw_source_file_id", "merchant_id", "source_type") REFERENCES "raw_source_files"("id", "merchant_id", "source_type") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "raw_source_file_revisions" ADD CONSTRAINT "raw_source_file_revisions_supersedes_fkey" FOREIGN KEY ("supersedes_raw_source_file_id", "merchant_id", "source_type") REFERENCES "raw_source_files"("id", "merchant_id", "source_type") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "raw_source_file_revisions" ADD CONSTRAINT "raw_source_file_revisions_lineage_fkey" FOREIGN KEY ("lineage_id", "merchant_id", "source_type") REFERENCES "raw_source_files"("id", "merchant_id", "source_type") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- Revision 1 is the lineage's first file (no link row); a chain holds at most 100 revisions, and
-- a file never supersedes itself (FEAT-IMP-01 D14, D15).
ALTER TABLE "raw_source_file_revisions" ADD CONSTRAINT "raw_source_file_revisions_revision_check"
  CHECK ("revision" BETWEEN 2 AND 100);
ALTER TABLE "raw_source_file_revisions" ADD CONSTRAINT "raw_source_file_revisions_distinct_check"
  CHECK ("raw_source_file_id" <> "supersedes_raw_source_file_id");

-- Links are evidence like the files they join (D8, D14): never updated, and deleted only inside a
-- transaction that set shipde.raw_import_purge = 'on' (approved retention/tenant purge path).
CREATE OR REPLACE FUNCTION raw_source_file_revisions_immutable() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF current_setting('shipde.raw_import_purge', true) IS DISTINCT FROM 'on' THEN
            RAISE EXCEPTION 'raw_source_file_revisions is append-only: delete requires the approved purge path'
                USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'raw_source_file_revisions is append-only: links cannot change'
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "raw_source_file_revisions_immutable"
BEFORE UPDATE OR DELETE ON "raw_source_file_revisions"
FOR EACH ROW EXECUTE FUNCTION raw_source_file_revisions_immutable();
