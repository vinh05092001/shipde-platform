-- FEAT-CAR-06 A1: current capability evidence per carrier account, environment and capability.
-- Additive only. Rows carry no request/response payload, credential or recipient data.
-- CreateTable
CREATE TABLE "carrier_capability_evidence" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "environment" VARCHAR(16) NOT NULL,
    "capability" VARCHAR(32) NOT NULL,
    "support" VARCHAR(32) NOT NULL,
    "evidence_level" VARCHAR(24) NOT NULL,
    "source" VARCHAR(32) NOT NULL,
    "source_ref" VARCHAR(200),
    "observed_at" TIMESTAMPTZ NOT NULL,
    "recorded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_capability_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carrier_capability_evidence_merchant_id_account_id_environm_key" ON "carrier_capability_evidence"("merchant_id", "account_id", "environment", "capability");

-- AddForeignKey
ALTER TABLE "carrier_capability_evidence" ADD CONSTRAINT "carrier_capability_evidence_merchant_id_account_id_fkey" FOREIGN KEY ("merchant_id", "account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed vocabularies (FEAT-CAR-06 D2): spec evidence levels, adapter support states and sources.
-- The capability list mirrors CAPABILITIES in capability-catalog.ts; a new code needs a migration.
ALTER TABLE "carrier_capability_evidence" ADD CONSTRAINT "carrier_capability_evidence_environment_check"
  CHECK ("environment" IN ('sandbox', 'production'));
ALTER TABLE "carrier_capability_evidence" ADD CONSTRAINT "carrier_capability_evidence_capability_check"
  CHECK ("capability" IN ('AUTHENTICATE', 'SHOP_ACCESS', 'ADDRESS_MAPPING', 'SERVICEABILITY',
    'QUOTE', 'EDD', 'CREATE', 'LOOKUP_BY_CLIENT_REF', 'UPDATE', 'CANCEL', 'LABEL', 'PICKUP',
    'TRACKING_POLL', 'STATUS_WEBHOOK', 'UPDATE_COD', 'REDELIVERY', 'RETURN', 'SETTLEMENT_API',
    'CLAIM_TICKET'));
ALTER TABLE "carrier_capability_evidence" ADD CONSTRAINT "carrier_capability_evidence_support_check"
  CHECK ("support" IN ('SUPPORTED', 'UNSUPPORTED', 'PARTNER_CONFIRMATION_REQUIRED', 'TEMPORARILY_UNAVAILABLE'));
ALTER TABLE "carrier_capability_evidence" ADD CONSTRAINT "carrier_capability_evidence_evidence_level_check"
  CHECK ("evidence_level" IN ('VERIFIED_OFFICIAL', 'VERIFIED_PARTNER', 'COMMUNITY_INDICATION', 'UNVERIFIED'));
ALTER TABLE "carrier_capability_evidence" ADD CONSTRAINT "carrier_capability_evidence_source_check"
  CHECK ("source" IN ('CONNECTION_TEST', 'CARRIER_CALL', 'PARTNER_CONFIRMATION', 'OFFICIAL_DOCUMENTATION'));
