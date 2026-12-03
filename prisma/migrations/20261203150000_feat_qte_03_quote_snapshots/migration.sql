-- FEAT-QTE-03 A1: immutable snapshot of the chosen carrier quote with its evidence. Additive only.
-- CreateTable
CREATE TABLE "quote_snapshots" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "carrier_code" "CarrierCodeEnum" NOT NULL,
    "service_code" VARCHAR(64) NOT NULL,
    "capture_key" VARCHAR(128) NOT NULL,
    "content_sha256" CHAR(64) NOT NULL,
    "request_body" TEXT NOT NULL,
    "request_sha256" CHAR(64) NOT NULL,
    "response_body" TEXT NOT NULL,
    "response_sha256" CHAR(64) NOT NULL,
    "normalized" JSONB NOT NULL,
    "total_payable_vnd" BIGINT NOT NULL,
    "fee_catalog_revision" VARCHAR(32) NOT NULL,
    "adapter_version" VARCHAR(64) NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "expiry_source" VARCHAR(16) NOT NULL,
    "captured_by" UUID NOT NULL,
    "correlation_id" UUID,
    "captured_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quote_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "quote_snapshots_id_merchant_id_key" ON "quote_snapshots"("id", "merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "quote_snapshots_merchant_id_capture_key_key" ON "quote_snapshots"("merchant_id", "capture_key");

-- CreateIndex
CREATE INDEX "quote_snapshots_merchant_id_order_id_idx" ON "quote_snapshots"("merchant_id", "order_id");

-- AddForeignKey
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_order_id_merchant_id_fkey" FOREIGN KEY ("order_id", "merchant_id") REFERENCES "orders"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Closed values, lower-case hex digests, non-empty bounded evidence, integer VND (FEAT-QTE-03 D3-D5).
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_digests_check"
  CHECK ("content_sha256" ~ '^[0-9a-f]{64}$' AND "request_sha256" ~ '^[0-9a-f]{64}$'
     AND "response_sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_bodies_check"
  CHECK (octet_length("request_body") BETWEEN 2 AND 65536
     AND octet_length("response_body") BETWEEN 2 AND 65536);
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_codes_check"
  CHECK ("service_code" <> '' AND "capture_key" <> '' AND "fee_catalog_revision" <> ''
     AND "adapter_version" <> '');
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_total_check"
  CHECK ("total_payable_vnd" BETWEEN 0 AND 9007199254740991);
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_expiry_check"
  CHECK ("expiry_source" IN ('PROVIDER', 'PLATFORM_POLICY') AND "expires_at" > "received_at");
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_normalized_check"
  CHECK (jsonb_typeof("normalized") = 'object');

-- Evidence is never rewritten (BR-QTE-01, FEAT-QTE-03 D6). No column may change, and a row is
-- deleted only inside a transaction that set shipde.quote_snapshot_purge = 'on' (approved
-- retention or tenant purge). The API never sets the flag.
CREATE OR REPLACE FUNCTION quote_snapshots_immutable() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF current_setting('shipde.quote_snapshot_purge', true) IS DISTINCT FROM 'on' THEN
            RAISE EXCEPTION 'quote_snapshots is immutable: delete requires the approved purge path'
                USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'quote_snapshots is immutable: rows cannot change'
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "quote_snapshots_immutable"
BEFORE UPDATE OR DELETE ON "quote_snapshots"
FOR EACH ROW EXECUTE FUNCTION quote_snapshots_immutable();
