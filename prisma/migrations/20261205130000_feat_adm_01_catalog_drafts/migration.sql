-- FEAT-ADM-01 A2 (D7): draft carrier catalog revisions. Only a revision registered here with
-- status DRAFT accepts row edits; the live revision is never registered, so it is never edited.
CREATE TABLE "carrier_catalog_drafts" (
    "catalog_revision" VARCHAR(40) NOT NULL,
    "source_revision" VARCHAR(40) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_catalog_drafts_pkey" PRIMARY KEY ("catalog_revision")
);
