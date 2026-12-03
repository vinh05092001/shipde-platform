-- FEAT-RET-06 A1: return issue cases. Missing, wrong or damaged goods found on a received return
-- open one case per return and issue type; the case opens one discrepancy (new type
-- R1_RETURN_GOODS, amount 0) and snapshots the return's evidence attachment ids. Rows are
-- append-only: an UPDATE is refused; deletes follow the merchant, return or discrepancy only.
-- The new enum value is only added here, never used in this migration.
ALTER TYPE "DiscrepancyTypeEnum" ADD VALUE 'R1_RETURN_GOODS';

CREATE TABLE "return_issue_cases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "return_record_id" UUID NOT NULL,
    "discrepancy_id" UUID NOT NULL,
    "issue_type" VARCHAR(16) NOT NULL,
    "waybill" VARCHAR(128) NOT NULL,
    "evidence_attachment_ids" UUID[] NOT NULL,
    "opened_by" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "return_issue_cases_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "return_issue_cases_merchant_id_fkey" FOREIGN KEY ("merchant_id")
        REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "return_issue_cases_return_record_id_fkey" FOREIGN KEY ("return_record_id")
        REFERENCES "return_records"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "return_issue_cases_discrepancy_id_fkey" FOREIGN KEY ("discrepancy_id")
        REFERENCES "discrepancies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "return_issue_cases_issue_type_check"
        CHECK ("issue_type" IN ('MISSING_ITEM', 'WRONG_ITEM', 'DAMAGED')),
    CONSTRAINT "return_issue_cases_waybill_check" CHECK (btrim("waybill") <> ''),
    CONSTRAINT "return_issue_cases_evidence_check"
        CHECK (cardinality("evidence_attachment_ids") >= 1
            AND array_position("evidence_attachment_ids", NULL) IS NULL)
);

CREATE UNIQUE INDEX "return_issue_cases_discrepancy_id_key"
    ON "return_issue_cases" ("discrepancy_id");
CREATE UNIQUE INDEX "return_issue_cases_return_record_id_issue_type_key"
    ON "return_issue_cases" ("return_record_id", "issue_type");
CREATE INDEX "return_issue_cases_merchant_id_opened_at_idx"
    ON "return_issue_cases" ("merchant_id", "opened_at");

CREATE OR REPLACE FUNCTION return_issue_cases_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'return_issue_cases is append-only'
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "return_issue_cases_immutable"
BEFORE UPDATE ON "return_issue_cases"
FOR EACH ROW EXECUTE FUNCTION return_issue_cases_immutable();
