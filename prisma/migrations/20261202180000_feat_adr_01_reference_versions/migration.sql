-- FEAT-ADR-01 Slice A3: versioned administrative reference data with import provenance.
-- Global reference data (no merchant_id). Rows are immutable after import; only status changes.
CREATE TABLE "address_reference_versions" (
    "id" UUID NOT NULL,
    "label" VARCHAR(64) NOT NULL,
    "source" VARCHAR(128) NOT NULL,
    "dataset_version" VARCHAR(32) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "province_count" INTEGER NOT NULL,
    "district_count" INTEGER NOT NULL,
    "ward_count" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "imported_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "imported_by" VARCHAR(64) NOT NULL,
    "activated_at" TIMESTAMPTZ,

    CONSTRAINT "address_reference_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "address_reference_versions_status_check" CHECK ("status" IN ('ACTIVE', 'INACTIVE')),
    CONSTRAINT "address_reference_versions_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "address_reference_versions_text_check" CHECK (
        "label" <> '' AND "source" <> '' AND "dataset_version" <> '' AND "imported_by" <> ''
    ),
    CONSTRAINT "address_reference_versions_counts_check" CHECK (
        "province_count" > 0 AND "district_count" >= 0 AND "ward_count" >= 0
    ),
    CONSTRAINT "address_reference_versions_activated_check" CHECK (
        "status" <> 'ACTIVE' OR "activated_at" IS NOT NULL
    )
);

CREATE UNIQUE INDEX "address_reference_versions_label_key" ON "address_reference_versions"("label");
-- Same file, same version: a repeated import is a no-op.
CREATE UNIQUE INDEX "address_reference_versions_sha256_key" ON "address_reference_versions"("sha256");
-- At most one active version; activation swaps it inside one transaction.
CREATE UNIQUE INDEX "address_reference_versions_single_active_key" ON "address_reference_versions"("status") WHERE "status" = 'ACTIVE';

CREATE TABLE "address_reference_units" (
    "version_id" UUID NOT NULL,
    "code" VARCHAR(8) NOT NULL,
    "level" VARCHAR(8) NOT NULL,
    "unit_type" VARCHAR(16) NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "parent_code" VARCHAR(8),
    "aliases" VARCHAR(32)[] NOT NULL,

    CONSTRAINT "address_reference_units_pkey" PRIMARY KEY ("version_id", "code"),
    CONSTRAINT "address_reference_units_level_check" CHECK ("level" IN ('PROVINCE', 'DISTRICT', 'WARD')),
    CONSTRAINT "address_reference_units_type_check" CHECK ("unit_type" IN (
        'Thành phố', 'Tỉnh', 'Quận', 'Huyện', 'Thị xã', 'Thị trấn', 'Phường', 'Xã', 'Đặc khu'
    )),
    CONSTRAINT "address_reference_units_code_check" CHECK ("code" ~ '^[0-9]{2,5}$'),
    CONSTRAINT "address_reference_units_name_check" CHECK ("name" <> ''),
    CONSTRAINT "address_reference_units_parent_check" CHECK (
        ("level" = 'PROVINCE') = ("parent_code" IS NULL)
    )
);

ALTER TABLE "address_reference_units" ADD CONSTRAINT "address_reference_units_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "address_reference_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A parent must exist in the same version.
ALTER TABLE "address_reference_units" ADD CONSTRAINT "address_reference_units_version_id_parent_code_fkey" FOREIGN KEY ("version_id", "parent_code") REFERENCES "address_reference_units"("version_id", "code") ON DELETE NO ACTION ON UPDATE NO ACTION;
