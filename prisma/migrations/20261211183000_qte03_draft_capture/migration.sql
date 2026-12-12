ALTER TABLE "quote_snapshots"
  ADD COLUMN "draft_input_sha256" CHAR(64),
  ADD COLUMN "leadtime_evidence" JSONB,
  ADD COLUMN "leadtime_received_at" TIMESTAMPTZ;

ALTER TABLE "shipment_create_commands"
  ADD COLUMN "quote_snapshot_id" UUID,
  ADD CONSTRAINT "shipment_create_commands_quote_snapshot_id_merchant_id_fkey"
    FOREIGN KEY ("quote_snapshot_id", "merchant_id") REFERENCES "quote_snapshots" ("id", "merchant_id")
    ON DELETE NO ACTION ON UPDATE CASCADE;
