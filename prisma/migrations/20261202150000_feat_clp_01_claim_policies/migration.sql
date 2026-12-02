-- FEAT-CLP-01 A1: versioned claim policies per carrier and claim category. Additive only.
-- CreateTable
CREATE TABLE "claim_policy_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_code" "CarrierCodeEnum" NOT NULL,
    "claim_category" VARCHAR(16) NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "trigger_event" VARCHAR(32) NOT NULL,
    "deadline_days" INTEGER NOT NULL,
    "evidence_requirements" VARCHAR(32)[] NOT NULL,
    "source_reference" VARCHAR(512) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "claim_policy_versions_merchant_id_carrier_code_claim_catego_key" ON "claim_policy_versions"("merchant_id", "carrier_code", "claim_category", "version");

-- AddForeignKey
ALTER TABLE "claim_policy_versions" ADD CONSTRAINT "claim_policy_versions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed value sets (FEAT-CLP-01 D3, D4). A1 writes DRAFT only; later slices add review states.
ALTER TABLE "claim_policy_versions" ADD CONSTRAINT "claim_policy_versions_values_check" CHECK (
  "status" IN ('DRAFT')
  AND "claim_category" IN ('LOST', 'DAMAGED', 'FEE', 'COD')
  AND "trigger_event" IN ('PICKED_UP', 'DELIVERED', 'RETURN_RECEIVED', 'STATEMENT_RECEIVED')
  AND "version" >= 1
  AND "deadline_days" BETWEEN 1 AND 365
  AND ("effective_to" IS NULL OR "effective_to" >= "effective_from")
);

-- Evidence checklist (D3): non-empty, one-dimensional, no NULL entry, only the seven known codes,
-- each at most once. A CHECK cannot hold a subquery, so uniqueness is spelled per known code.
ALTER TABLE "claim_policy_versions" ADD CONSTRAINT "claim_policy_versions_evidence_check" CHECK (
  cardinality("evidence_requirements") BETWEEN 1 AND 7
  AND array_ndims("evidence_requirements") = 1
  AND array_position("evidence_requirements", NULL) IS NULL
  AND "evidence_requirements" <@ ARRAY['PACKING_PHOTO', 'PACKING_VIDEO', 'INVOICE', 'DELIVERY_PROOF', 'RETURN_RECEIPT_PHOTO', 'CARRIER_STATEMENT', 'CORRESPONDENCE']::VARCHAR(32)[]
  AND cardinality(array_positions("evidence_requirements", 'PACKING_PHOTO')) <= 1
  AND cardinality(array_positions("evidence_requirements", 'PACKING_VIDEO')) <= 1
  AND cardinality(array_positions("evidence_requirements", 'INVOICE')) <= 1
  AND cardinality(array_positions("evidence_requirements", 'DELIVERY_PROOF')) <= 1
  AND cardinality(array_positions("evidence_requirements", 'RETURN_RECEIPT_PHOTO')) <= 1
  AND cardinality(array_positions("evidence_requirements", 'CARRIER_STATEMENT')) <= 1
  AND cardinality(array_positions("evidence_requirements", 'CORRESPONDENCE')) <= 1
);
