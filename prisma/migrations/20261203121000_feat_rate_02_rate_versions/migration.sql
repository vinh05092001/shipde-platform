-- FEAT-RATE-02 A1: structured contract rate versions and their weight brackets. Additive only.
-- CreateTable
CREATE TABLE "rate_contract_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "service_code" VARCHAR(64) NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "source_reference" VARCHAR(512) NOT NULL,
    "volumetric_divisor" INTEGER,
    "weight_rounding_step_g" INTEGER NOT NULL,
    "vat_rate_bps" INTEGER NOT NULL,
    "prices_include_vat" BOOLEAN NOT NULL,
    "vat_rounding" VARCHAR(16) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_contract_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_rules" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "zone" VARCHAR(32) NOT NULL,
    "weight_from_g" INTEGER NOT NULL,
    "weight_to_g" INTEGER NOT NULL,
    "fee_vnd" BIGINT NOT NULL,
    "step_g" INTEGER,
    "step_fee_vnd" BIGINT,

    CONSTRAINT "rate_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rate_contract_versions_merchant_id_id_key" ON "rate_contract_versions"("merchant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_contract_versions_merchant_id_carrier_account_id_servi_key" ON "rate_contract_versions"("merchant_id", "carrier_account_id", "service_code", "version");

-- CreateIndex
CREATE UNIQUE INDEX "rate_rules_version_id_zone_weight_from_g_key" ON "rate_rules"("version_id", "zone", "weight_from_g");

-- AddForeignKey
ALTER TABLE "rate_contract_versions" ADD CONSTRAINT "rate_contract_versions_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_rules" ADD CONSTRAINT "rate_rules_merchant_id_version_id_fkey" FOREIGN KEY ("merchant_id", "version_id") REFERENCES "rate_contract_versions"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed value sets and bounds (FEAT-RATE-02 D3, D4). A1 writes DRAFT only.
ALTER TABLE "rate_contract_versions" ADD CONSTRAINT "rate_contract_versions_values_check" CHECK (
  "status" IN ('DRAFT')
  AND "vat_rounding" IN ('HALF_UP', 'UP', 'DOWN')
  AND "version" >= 1
  AND "service_code" ~ '^[A-Z0-9][A-Z0-9_]{0,63}$'
  AND length(btrim("source_reference")) > 0
  AND ("volumetric_divisor" IS NULL OR "volumetric_divisor" BETWEEN 1000 AND 20000)
  AND "weight_rounding_step_g" BETWEEN 1 AND 10000
  AND "vat_rate_bps" BETWEEN 0 AND 10000
  AND ("effective_to" IS NULL OR "effective_to" >= "effective_from")
);

-- Brackets are whole grams and whole VND; an extra step has both its size and its fee or neither.
ALTER TABLE "rate_rules" ADD CONSTRAINT "rate_rules_values_check" CHECK (
  "zone" IN ('INTRA_PROVINCE', 'INTRA_REGION', 'ADJACENT_REGION', 'INTER_REGION', 'SPECIAL')
  AND "weight_from_g" >= 0
  AND "weight_to_g" > "weight_from_g"
  AND "weight_to_g" <= 1000000
  AND "fee_vnd" BETWEEN 0 AND 1000000000
  AND (("step_g" IS NULL AND "step_fee_vnd" IS NULL)
    OR ("step_g" IS NOT NULL AND "step_fee_vnd" IS NOT NULL
      AND "step_g" BETWEEN 1 AND 1000000 AND "step_fee_vnd" BETWEEN 0 AND 1000000000))
);
