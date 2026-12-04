-- FEAT-SEC-02 A1: time-bound support access grants per shop. Additive only.
-- CreateTable
CREATE TABLE "support_access_grants" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "purpose" VARCHAR(32) NOT NULL,
    "granted_by" UUID NOT NULL,
    "granted_at" TIMESTAMPTZ NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked_by" UUID,
    "revoked_at" TIMESTAMPTZ,

    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_access_grants_merchant_id_granted_at_idx" ON "support_access_grants"("merchant_id", "granted_at");

-- AddForeignKey
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed purposes, a 1 to 72 hour window, and a revocation that names who and when (FEAT-SEC-02 D2, D3).
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_values_check" CHECK (
  "purpose" IN ('SUPPORT_REQUEST', 'ONBOARDING', 'DATA_CORRECTION', 'CARRIER_CONNECTION')
  AND "expires_at" > "granted_at"
  AND "expires_at" <= "granted_at" + INTERVAL '72 hours'
  AND (("revoked_by" IS NULL) = ("revoked_at" IS NULL))
  AND ("revoked_at" IS NULL OR "revoked_at" >= "granted_at")
);
