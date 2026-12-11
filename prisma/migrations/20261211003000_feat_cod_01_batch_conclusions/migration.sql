ALTER TABLE "billable_events"
  ADD COLUMN "source_type" VARCHAR(24) NOT NULL DEFAULT 'LEGACY_STATEMENT_ROW',
  ADD COLUMN "source_import_line_id" UUID,
  ADD COLUMN "source_line_number" INTEGER,
  ADD CONSTRAINT "billable_events_source_check" CHECK (
    ("source_type" = 'LEGACY_STATEMENT_ROW' AND "source_import_line_id" IS NULL AND "source_line_number" IS NULL)
    OR ("source_type" = 'PROMOTED_IMPORT_LINE' AND "source_import_line_id" IS NOT NULL
        AND "source_import_line_id" = "statement_row_id" AND "source_line_number" IS NOT NULL
        AND "source_line_number" > 0)
  );

CREATE TABLE "batch_conclusions" (
  "id" UUID NOT NULL,
  "merchant_id" UUID NOT NULL,
  "batch_id" UUID NOT NULL,
  "import_id" UUID NOT NULL,
  "concluded_by" UUID NOT NULL,
  "concluded_at" TIMESTAMPTZ NOT NULL,
  "recorded_count" INTEGER NOT NULL,
  "evidence" JSONB NOT NULL,
  CONSTRAINT "batch_conclusions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "batch_conclusions_evidence_check"
    CHECK (jsonb_typeof("evidence") = 'array' AND "recorded_count" >= 0),
  CONSTRAINT "batch_conclusions_batch_fkey" FOREIGN KEY ("merchant_id", "batch_id")
    REFERENCES "settlement_batches"("merchant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "batch_conclusions_import_fkey" FOREIGN KEY ("import_id", "merchant_id")
    REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "batch_conclusions_merchant_id_batch_id_import_id_key"
  ON "batch_conclusions"("merchant_id", "batch_id", "import_id");
CREATE INDEX "batch_conclusions_import_id_merchant_id_idx" ON "batch_conclusions"("import_id", "merchant_id");

CREATE FUNCTION reject_batch_conclusion_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'batch conclusion is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER batch_conclusions_no_update
  BEFORE UPDATE ON "batch_conclusions" FOR EACH ROW EXECUTE FUNCTION reject_batch_conclusion_update();
