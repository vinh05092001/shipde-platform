-- FEAT-AUD-08 Slice A1: immutable audit runs of a shipment's expected fee. New table only.
CREATE TABLE "audit_runs" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "run_number" INTEGER NOT NULL,
    "previous_run_id" UUID,
    "rule_set" VARCHAR(32) NOT NULL,
    "rule_version" INTEGER NOT NULL,
    "input_snapshot_hash" CHAR(64) NOT NULL,
    "inputs" JSONB NOT NULL,
    "rules" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audit_runs_run_number_check" CHECK ("run_number" >= 1),
    -- The first run of a shipment links to nothing; every rerun links to the run it follows (D3).
    CONSTRAINT "audit_runs_previous_check" CHECK (("run_number" = 1) = ("previous_run_id" IS NULL)),
    CONSTRAINT "audit_runs_rule_set_check" CHECK ("rule_set" IN ('EXPECTED_BASE_FREIGHT')),
    CONSTRAINT "audit_runs_rule_version_check" CHECK ("rule_version" IN (1)),
    CONSTRAINT "audit_runs_hash_check" CHECK ("input_snapshot_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "audit_runs_snapshot_check" CHECK (
        jsonb_typeof("inputs") = 'object' AND jsonb_typeof("rules") = 'object' AND jsonb_typeof("result") = 'object'
    ),
    -- Printable ASCII only, so the code-point length the API checks equals the stored length.
    CONSTRAINT "audit_runs_key_check" CHECK ("idempotency_key" ~ '^[!-~]{16,128}$')
);

CREATE UNIQUE INDEX "audit_runs_id_merchant_id_shipment_id_key" ON "audit_runs"("id", "merchant_id", "shipment_id");
-- One Idempotency-Key per shop names one run forever.
CREATE UNIQUE INDEX "audit_runs_merchant_id_idempotency_key_key" ON "audit_runs"("merchant_id", "idempotency_key");
-- Runs of a shipment are numbered 1, 2, 3 ... and a run is followed by at most one rerun (D4).
CREATE UNIQUE INDEX "audit_runs_shipment_id_run_number_key" ON "audit_runs"("shipment_id", "run_number");
CREATE UNIQUE INDEX "audit_runs_previous_run_id_key" ON "audit_runs"("previous_run_id");

ALTER TABLE "audit_runs" ADD CONSTRAINT "audit_runs_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_runs" ADD CONSTRAINT "audit_runs_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A rerun links only to a run of the same shop and shipment.
ALTER TABLE "audit_runs" ADD CONSTRAINT "audit_runs_previous_run_id_merchant_id_shipment_id_fkey" FOREIGN KEY ("previous_run_id", "merchant_id", "shipment_id") REFERENCES "audit_runs"("id", "merchant_id", "shipment_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- A stored run is evidence: nothing rewrites it; a rerun inserts a new row (D2).
CREATE FUNCTION audit_runs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_runs rows are immutable' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER trg_audit_runs_immutable
BEFORE UPDATE ON "audit_runs"
FOR EACH ROW EXECUTE FUNCTION audit_runs_immutable();
