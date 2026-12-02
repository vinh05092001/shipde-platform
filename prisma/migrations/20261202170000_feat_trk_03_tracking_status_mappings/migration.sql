-- FEAT-TRK-03 A1: versioned carrier tracking status mapping (raw carrier status -> canonical
-- shipment status). Platform reference data: no merchant_id. A version is in force from its
-- effective_from until the same carrier's next effective_from; one carrier cannot start two
-- versions at the same instant, so versions never overlap and the version for an instant is
-- deterministic (D3). Additive only.
-- CreateTable
CREATE TABLE "tracking_status_mapping_versions" (
    "id" UUID NOT NULL,
    "carrier_code" "CarrierCodeEnum" NOT NULL,
    "version" VARCHAR(40) NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "source" VARCHAR(200) NOT NULL,
    "evidence_ref" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracking_status_mapping_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_status_mappings" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "raw_status" VARCHAR(100) NOT NULL,
    "canonical_status" VARCHAR(30) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracking_status_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tracking_status_mapping_versions_carrier_code_version_key" ON "tracking_status_mapping_versions"("carrier_code", "version");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_status_mapping_versions_carrier_code_effective_fro_key" ON "tracking_status_mapping_versions"("carrier_code", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_status_mappings_version_id_raw_status_key" ON "tracking_status_mappings"("version_id", "raw_status");

-- AddForeignKey
ALTER TABLE "tracking_status_mappings" ADD CONSTRAINT "tracking_status_mappings_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "tracking_status_mapping_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- "Blank" means made only of the characters JavaScript String.prototype.trim() strips (the
-- resolver's rule): ASCII whitespace and line terminators, NBSP, Unicode space separators, BOM.
-- One-argument btrim would strip ordinary spaces only, so a tab-only value would pass.
-- Provenance is required: a version without a label, source or evidence is never stored.
ALTER TABLE "tracking_status_mapping_versions" ADD CONSTRAINT "tracking_status_mapping_versions_text_check" CHECK ("version" !~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$' AND "source" !~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$' AND "evidence_ref" !~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$');

-- A raw key is matched exactly as the carrier sends it, so a stored key is never blank (D4).
ALTER TABLE "tracking_status_mappings" ADD CONSTRAINT "tracking_status_mappings_raw_status_check" CHECK ("raw_status" !~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$');

-- Operational canonical taxonomy of FEAT-CAR-01 (CAR-GAP-05). DRAFT and command states are never
-- a carrier observation, and there is no catch-all: an unknown raw status has no row (D2).
ALTER TABLE "tracking_status_mappings" ADD CONSTRAINT "tracking_status_mappings_canonical_status_check" CHECK ("canonical_status" IN ('READY_TO_PICK', 'PICKING', 'PICKED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED', 'LOST', 'DAMAGED'));
