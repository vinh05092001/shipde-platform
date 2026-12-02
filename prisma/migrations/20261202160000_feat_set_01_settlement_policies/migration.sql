-- FEAT-SET-01 A1: versioned settlement policies per carrier account. Additive only.
-- CreateTable
CREATE TABLE "settlement_policy_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "eligibility_days_after_delivery" INTEGER NOT NULL,
    "batch_weekdays" INTEGER[] NOT NULL,
    "batch_cutoff_time" VARCHAR(5) NOT NULL,
    "transfer_lag_business_days" INTEGER NOT NULL,
    "holidays" DATE[] NOT NULL DEFAULT ARRAY[]::DATE[],
    "source_reference" VARCHAR(512) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "settlement_policy_versions_merchant_id_carrier_account_id_v_key" ON "settlement_policy_versions"("merchant_id", "carrier_account_id", "version");

-- AddForeignKey
ALTER TABLE "settlement_policy_versions" ADD CONSTRAINT "settlement_policy_versions_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- True when a list has no NULL element and no duplicate. A CHECK cannot hold a subquery, so the
-- set test lives in an IMMUTABLE function. A NULL list is excluded by the NOT NULL columns.
CREATE FUNCTION "settlement_policy_list_is_set"(items anyarray) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT count(v) = count(*) AND count(DISTINCT v) = count(*) FROM unnest(items) AS u(v) $$;

-- Closed value ranges (FEAT-SET-01 D3, D4). A1 writes DRAFT only; later slices add review states.
ALTER TABLE "settlement_policy_versions" ADD CONSTRAINT "settlement_policy_versions_values_check" CHECK (
  "status" IN ('DRAFT')
  AND "version" >= 1
  AND "eligibility_days_after_delivery" BETWEEN 0 AND 90
  AND "transfer_lag_business_days" BETWEEN 0 AND 30
  AND array_ndims("batch_weekdays") = 1
  AND cardinality("batch_weekdays") BETWEEN 1 AND 7
  AND "batch_weekdays" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]
  AND "settlement_policy_list_is_set"("batch_weekdays")
  AND COALESCE(array_ndims("holidays"), 1) = 1
  AND cardinality("holidays") <= 60
  AND "settlement_policy_list_is_set"("holidays")
  AND "batch_cutoff_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND "source_reference" ~ '[^[:space:]]'
  AND ("effective_to" IS NULL OR "effective_to" >= "effective_from")
);
