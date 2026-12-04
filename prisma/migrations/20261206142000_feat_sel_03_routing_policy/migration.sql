-- FEAT-SEL-03 A2: versioned auto-routing policy per shop (D7). Additive only.
-- CreateTable
CREATE TABLE "routing_policy_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "strategy" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routing_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "routing_policy_versions_merchant_id_version_key" ON "routing_policy_versions"("merchant_id", "version");

-- AddForeignKey
ALTER TABLE "routing_policy_versions" ADD CONSTRAINT "routing_policy_versions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Versions start at 1; the strategy is one of the three routing strategies (D7).
ALTER TABLE "routing_policy_versions" ADD CONSTRAINT "routing_policy_versions_values_check" CHECK (
  "version" >= 1
  AND "strategy" IN ('CHEAPEST', 'FASTEST', 'BALANCED')
);
