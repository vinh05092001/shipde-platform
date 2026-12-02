-- FEAT-ADR-02 A1: versioned carrier address mapping (canonical administrative code -> carrier
-- identifier). Platform reference data: no merchant_id. A version covers [effective_from,
-- effective_to); one carrier cannot start two versions at the same instant, so the effective
-- version for a timestamp is deterministic. Additive only.
-- CreateEnum
CREATE TYPE "CarrierAddressLevelEnum" AS ENUM ('PROVINCE', 'DISTRICT', 'WARD');

-- CreateTable
CREATE TABLE "carrier_address_mapping_versions" (
    "id" UUID NOT NULL,
    "carrier_code" "CarrierCodeEnum" NOT NULL,
    "version" VARCHAR(40) NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "effective_to" TIMESTAMPTZ(6),
    "source" VARCHAR(200) NOT NULL,
    "evidence_ref" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_address_mapping_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_address_mappings" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "level" "CarrierAddressLevelEnum" NOT NULL,
    "canonical_code" VARCHAR(20) NOT NULL,
    "carrier_identifier" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_address_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carrier_address_mapping_versions_carrier_code_version_key" ON "carrier_address_mapping_versions"("carrier_code", "version");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_address_mapping_versions_carrier_code_effective_fro_key" ON "carrier_address_mapping_versions"("carrier_code", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_address_mappings_version_id_level_canonical_code_key" ON "carrier_address_mappings"("version_id", "level", "canonical_code");

-- AddForeignKey
ALTER TABLE "carrier_address_mappings" ADD CONSTRAINT "carrier_address_mappings_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "carrier_address_mapping_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- An open-ended version has no effective_to; a closed one must end after it starts.
ALTER TABLE "carrier_address_mapping_versions" ADD CONSTRAINT "carrier_address_mapping_versions_range_check" CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from");

-- Boundaries are finite instants in UTC years 0000-9999: 'infinity' or a 5-digit year would be
-- selected by a lookup and then fail to decode in Prisma (a 500 instead of a resolution).
ALTER TABLE "carrier_address_mapping_versions" ADD CONSTRAINT "carrier_address_mapping_versions_finite_check" CHECK (isfinite("effective_from") AND "effective_from" >= '0001-01-01 00:00:00+00 BC' AND "effective_from" < '10000-01-01 00:00:00+00' AND ("effective_to" IS NULL OR (isfinite("effective_to") AND "effective_to" >= '0001-01-01 00:00:00+00 BC' AND "effective_to" < '10000-01-01 00:00:00+00')));

-- Boundaries are whole milliseconds, so the API's millisecond ISO output is the stored value and
-- an effective version never reports a range that excludes its own resolved_at (D4).
ALTER TABLE "carrier_address_mapping_versions" ADD CONSTRAINT "carrier_address_mapping_versions_precision_check" CHECK (date_trunc('milliseconds', "effective_from") = "effective_from" AND ("effective_to" IS NULL OR date_trunc('milliseconds', "effective_to") = "effective_to"));

-- A blank carrier identifier would read as MAPPED with nothing to send; it is never stored (D3).
-- "Blank" is exactly what the resolver's JavaScript trim() removes: ECMAScript WhiteSpace and
-- LineTerminator code points, listed explicitly so the result does not depend on the DB locale.
ALTER TABLE "carrier_address_mappings" ADD CONSTRAINT "carrier_address_mappings_identifier_check" CHECK ("carrier_identifier" !~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$');
