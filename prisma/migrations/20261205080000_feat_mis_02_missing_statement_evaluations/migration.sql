-- FEAT-MIS-02 A1: append-only re-evaluation history of missing-statement classifications.
-- Additive only. Rows hold states, reason codes, instants and a policy version id: no money
-- amount, PII or free text.

-- Target of the tenant-pinned composite foreign key below; id is already unique, so this always
-- builds and changes no row.
CREATE UNIQUE INDEX "shipments_merchant_id_id_key" ON "shipments"("merchant_id", "id");

-- CreateTable
CREATE TABLE "missing_statement_evaluations" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "evaluated_at" TIMESTAMPTZ NOT NULL,
    "outcome" VARCHAR(40) NOT NULL,
    "reason_code" VARCHAR(32),
    "policy_version_id" VARCHAR(128),
    "milestone_a" TIMESTAMPTZ,
    "milestone_b" TIMESTAMPTZ,
    "milestone_c" TIMESTAMPTZ,
    "delivered_at" TIMESTAMPTZ,
    "has_statement_line" BOOLEAN NOT NULL,
    "valid_exclusion" BOOLEAN NOT NULL,
    "causes" TEXT[],
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "missing_statement_evaluations_pkey" PRIMARY KEY ("id")
);

-- One sequence per waybill (D7): a concurrent duplicate append fails instead of forking history.
CREATE UNIQUE INDEX "missing_statement_evaluations_merchant_id_shipment_id_seque_key" ON "missing_statement_evaluations"("merchant_id", "shipment_id", "sequence");

-- AddForeignKey: a row can only point at a shipment of its own merchant.
ALTER TABLE "missing_statement_evaluations" ADD CONSTRAINT "missing_statement_evaluations_merchant_id_shipment_id_fkey" FOREIGN KEY ("merchant_id", "shipment_id") REFERENCES "shipments"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed vocabularies and the shape of each outcome (D3-D5).
ALTER TABLE "missing_statement_evaluations" ADD CONSTRAINT "missing_statement_evaluations_shape_check" CHECK (
    "sequence" >= 1
    AND "outcome" IN ('NOT_ELIGIBLE', 'ELIGIBLE_WAITING_BATCH', 'BATCH_CLOSED_WAITING_TRANSFER',
        'OVERDUE_MISSING_COD_SUSPECTED', 'VALID_EXCLUSION', 'DATA_INCOMPLETE', 'STATEMENT_RECEIVED')
    AND ("reason_code" IS NULL OR "reason_code" IN ('NO_DELIVERY_TIME', 'NO_SETTLEMENT_POLICY',
        'INVALID_SETTLEMENT_POLICY', 'NO_BATCH_CLOSE'))
    AND (("outcome" = 'DATA_INCOMPLETE') = ("reason_code" IS NOT NULL))
    AND ("policy_version_id" IS NULL OR char_length("policy_version_id") >= 1)
    AND (("outcome" IN ('DATA_INCOMPLETE', 'STATEMENT_RECEIVED')) = ("milestone_a" IS NULL))
    AND (("milestone_a" IS NULL) = ("milestone_b" IS NULL))
    AND (("milestone_a" IS NULL) = ("milestone_c" IS NULL))
    AND (("outcome" = 'STATEMENT_RECEIVED') = "has_statement_line")
    AND "causes" IS NOT NULL
    AND cardinality("causes") BETWEEN 1 AND 3
    AND "causes" <@ ARRAY['INITIAL', 'TIME', 'DATA', 'POLICY']::TEXT[]
    AND (("sequence" = 1) = ("causes" = ARRAY['INITIAL']::TEXT[]))
);

-- Append-only (D7): an entry is never rewritten. Delete stays possible for the shipment and
-- merchant cascade.
CREATE FUNCTION missing_statement_evaluations_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'missing_statement_evaluations is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER missing_statement_evaluations_no_update BEFORE UPDATE ON "missing_statement_evaluations"
    FOR EACH ROW EXECUTE FUNCTION missing_statement_evaluations_append_only();
