-- FEAT-RATE-05 A2: named test examples with one expected answer per rate version. Additive only.
-- CreateTable
CREATE TABLE "rate_test_examples" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "zone" VARCHAR(32) NOT NULL,
    "actual_weight_g" INTEGER NOT NULL,
    "length_cm" INTEGER,
    "width_cm" INTEGER,
    "height_cm" INTEGER,
    "expected_total_vnd" BIGINT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_test_examples_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rate_test_examples_merchant_id_version_id_name_key" ON "rate_test_examples"("merchant_id", "version_id", "name");

-- AddForeignKey
ALTER TABLE "rate_test_examples" ADD CONSTRAINT "rate_test_examples_merchant_id_version_id_fkey" FOREIGN KEY ("merchant_id", "version_id") REFERENCES "rate_contract_versions"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The A1 simulation bounds (D4, D8): all three box sides or none; a whole VND total or NULL
-- (the parcel must not be priced). A name holds a character outside the exact set
-- String.prototype.trim() removes, written as code points so the rule is locale-free.
ALTER TABLE "rate_test_examples" ADD CONSTRAINT "rate_test_examples_values_check" CHECK (
  "zone" IN ('INTRA_PROVINCE', 'INTRA_REGION', 'ADJACENT_REGION', 'INTER_REGION', 'SPECIAL')
  AND "name" ~ '[^\u0009-\u000D    -     　﻿]'
  AND "actual_weight_g" BETWEEN 0 AND 1000000
  AND (("length_cm" IS NULL AND "width_cm" IS NULL AND "height_cm" IS NULL)
    OR ("length_cm" BETWEEN 1 AND 1000 AND "width_cm" BETWEEN 1 AND 1000
      AND "height_cm" BETWEEN 1 AND 1000))
  AND ("expected_total_vnd" IS NULL OR "expected_total_vnd" BETWEEN 0 AND 9007199254740991)
);
