-- FEAT-SEL-02 A1: versioned recommendation weights per shop. Additive only.
-- CreateTable
CREATE TABLE "recommendation_weight_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "cost_weight" INTEGER NOT NULL,
    "speed_weight" INTEGER NOT NULL,
    "reliability_weight" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recommendation_weight_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "recommendation_weight_versions_merchant_id_version_key" ON "recommendation_weight_versions"("merchant_id", "version");

-- AddForeignKey
ALTER TABLE "recommendation_weight_versions" ADD CONSTRAINT "recommendation_weight_versions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Whole-percent weights that add up to exactly 100; versions start at 1 (FEAT-SEL-02 D2, D4).
ALTER TABLE "recommendation_weight_versions" ADD CONSTRAINT "recommendation_weight_versions_values_check" CHECK (
  "version" >= 1
  AND "cost_weight" BETWEEN 0 AND 100
  AND "speed_weight" BETWEEN 0 AND 100
  AND "reliability_weight" BETWEEN 0 AND 100
  AND "cost_weight" + "speed_weight" + "reliability_weight" = 100
);
