-- Preserve the revision served before A3, including installations where the catalog is unseeded.
BEGIN;

CREATE TABLE "carrier_catalog_publications" (
    "catalog_revision" VARCHAR(40) NOT NULL,
    "previous_live_revision" VARCHAR(40),
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "carrier_catalog_publications_pkey" PRIMARY KEY ("catalog_revision"),
    CONSTRAINT "carrier_catalog_publications_previous_live_revision_fkey"
        FOREIGN KEY ("previous_live_revision") REFERENCES "carrier_catalog_publications"("catalog_revision")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "carrier_catalog_publications_revision_order_check"
        CHECK ("previous_live_revision" IS NULL OR "catalog_revision" > "previous_live_revision")
);

CREATE UNIQUE INDEX "carrier_catalog_publications_previous_live_revision_key"
    ON "carrier_catalog_publications"("previous_live_revision");

CREATE TABLE "carrier_catalog_live" (
    "id" INTEGER NOT NULL,
    "catalog_revision" VARCHAR(40) NOT NULL,
    CONSTRAINT "carrier_catalog_live_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "carrier_catalog_live_singleton_check" CHECK ("id" = 1),
    CONSTRAINT "carrier_catalog_live_catalog_revision_fkey"
        FOREIGN KEY ("catalog_revision") REFERENCES "carrier_catalog_publications"("catalog_revision")
        ON DELETE RESTRICT ON UPDATE RESTRICT
);

INSERT INTO "carrier_catalog_publications" ("catalog_revision") VALUES ('CATALOG-2026-10-31');
INSERT INTO "carrier_catalog_live" ("id", "catalog_revision") VALUES (1, 'CATALOG-2026-10-31');

COMMIT;
