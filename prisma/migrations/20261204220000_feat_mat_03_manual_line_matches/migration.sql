-- FEAT-MAT-03 A1: manual link/unlink of a carrier statement line to a shipment (additive).

-- Composite keys so a match row can only join a line and a shipment of its own shop.
CREATE UNIQUE INDEX "shipments_id_merchant_id_key" ON "shipments"("id", "merchant_id");
CREATE UNIQUE INDEX "carrier_statement_import_lines_id_merchant_id_key" ON "carrier_statement_import_lines"("id", "merchant_id");

-- CreateTable
CREATE TABLE "carrier_statement_line_matches" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "link_reason" VARCHAR(500) NOT NULL,
    "linked_by" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unlink_reason" VARCHAR(500),
    "unlinked_by" UUID,
    "unlinked_at" TIMESTAMPTZ,

    CONSTRAINT "carrier_statement_line_matches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "carrier_statement_line_matches_merchant_id_line_id_idx" ON "carrier_statement_line_matches"("merchant_id", "line_id");

-- CreateIndex
CREATE INDEX "carrier_statement_line_matches_merchant_id_shipment_id_idx" ON "carrier_statement_line_matches"("merchant_id", "shipment_id");

-- AddForeignKey
ALTER TABLE "carrier_statement_line_matches" ADD CONSTRAINT "carrier_statement_line_matches_line_id_merchant_id_fkey" FOREIGN KEY ("line_id", "merchant_id") REFERENCES "carrier_statement_import_lines"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_statement_line_matches" ADD CONSTRAINT "carrier_statement_line_matches_shipment_id_merchant_id_fkey" FOREIGN KEY ("shipment_id", "merchant_id") REFERENCES "shipments"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- At most one LINKED row per line (FEAT-MAT-03 D6); not expressible in the Prisma schema.
CREATE UNIQUE INDEX "carrier_statement_line_matches_linked_line_key" ON "carrier_statement_line_matches"("line_id") WHERE "status" = 'LINKED';

-- Closed status list; a LINKED row has no unlink data, an UNLINKED row has all of it (D4, D7).
ALTER TABLE "carrier_statement_line_matches"
    ADD CONSTRAINT "carrier_statement_line_matches_status_check" CHECK ("status" IN ('LINKED', 'UNLINKED')),
    ADD CONSTRAINT "carrier_statement_line_matches_link_reason_check" CHECK (btrim("link_reason") <> ''),
    ADD CONSTRAINT "carrier_statement_line_matches_unlink_check" CHECK (
        ("status" = 'LINKED' AND "unlink_reason" IS NULL AND "unlinked_by" IS NULL AND "unlinked_at" IS NULL)
        OR ("status" = 'UNLINKED' AND "unlink_reason" IS NOT NULL AND btrim("unlink_reason") <> ''
            AND "unlinked_by" IS NOT NULL AND "unlinked_at" IS NOT NULL AND "unlinked_at" >= "linked_at")
    );
