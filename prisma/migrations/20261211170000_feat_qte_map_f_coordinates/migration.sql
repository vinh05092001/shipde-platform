CREATE TYPE "WarehouseLocationSource" AS ENUM ('OWNER_PIN');

ALTER TABLE "warehouses"
    ADD COLUMN "latitude" DECIMAL(9,6),
    ADD COLUMN "longitude" DECIMAL(9,6),
    ADD COLUMN "location_source" "WarehouseLocationSource",
    ADD COLUMN "location_pinned_at" TIMESTAMPTZ,
    ADD CONSTRAINT "warehouses_location_pair_check" CHECK (
        ("latitude" IS NULL AND "longitude" IS NULL AND "location_source" IS NULL AND "location_pinned_at" IS NULL)
        OR ("latitude" IS NOT NULL AND "longitude" IS NOT NULL
            AND "latitude" BETWEEN 8 AND 24 AND "longitude" BETWEEN 102 AND 118
            AND "location_source" IS NOT NULL AND "location_pinned_at" IS NOT NULL)
    );

CREATE TABLE "ward_reference_points" (
    "ward_code" VARCHAR(8) PRIMARY KEY,
    "latitude" DECIMAL(9,6) NOT NULL CHECK ("latitude" BETWEEN 8 AND 24),
    "longitude" DECIMAL(9,6) NOT NULL CHECK ("longitude" BETWEEN 102 AND 118),
    "source" VARCHAR(32) NOT NULL,
    "license" VARCHAR(32) NOT NULL,
    "dataset_version" VARCHAR(64) NOT NULL,
    "imported_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
