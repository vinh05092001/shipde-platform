-- FEAT-SHP-03 Slice A2: a bulk create that runs in the background, with progress and a stored
-- per-row report. Each row is still a FEAT-SHP-02 create command keyed from the job id and row index.
CREATE TABLE "shipment_bulk_create_jobs" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "row_count" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "runner_id" UUID NOT NULL,
    "heartbeat_at" TIMESTAMPTZ NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,

    CONSTRAINT "shipment_bulk_create_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shipment_bulk_create_jobs_key_check" CHECK (char_length("idempotency_key") BETWEEN 16 AND 128),
    CONSTRAINT "shipment_bulk_create_jobs_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
    -- BULK_JOB_MAX_ROWS in shipment-bulk-create-policy.ts.
    CONSTRAINT "shipment_bulk_create_jobs_rows_check" CHECK ("row_count" BETWEEN 1 AND 100),
    CONSTRAINT "shipment_bulk_create_jobs_status_check" CHECK ("status" IN ('RUNNING', 'COMPLETED')),
    CONSTRAINT "shipment_bulk_create_jobs_completed_check" CHECK (("status" = 'COMPLETED') = ("completed_at" IS NOT NULL))
);

-- One Idempotency-Key per shop names one job forever.
CREATE UNIQUE INDEX "shipment_bulk_create_jobs_merchant_id_idempotency_key_key" ON "shipment_bulk_create_jobs"("merchant_id", "idempotency_key");

ALTER TABLE "shipment_bulk_create_jobs" ADD CONSTRAINT "shipment_bulk_create_jobs_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One stored answer per row of a job: the A1 row answer when the row ran.
CREATE TABLE "shipment_bulk_create_job_rows" (
    "job_id" UUID NOT NULL,
    "row_index" INTEGER NOT NULL,
    "merchant_id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "result" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_bulk_create_job_rows_pkey" PRIMARY KEY ("job_id", "row_index"),
    CONSTRAINT "shipment_bulk_create_job_rows_index_check" CHECK ("row_index" BETWEEN 0 AND 99),
    CONSTRAINT "shipment_bulk_create_job_rows_outcome_check" CHECK ("outcome" IN ('COMMAND', 'REJECTED', 'NOT_CONFIRMED'))
);

CREATE INDEX "shipment_bulk_create_job_rows_merchant_id_job_id_idx" ON "shipment_bulk_create_job_rows"("merchant_id", "job_id");

ALTER TABLE "shipment_bulk_create_job_rows" ADD CONSTRAINT "shipment_bulk_create_job_rows_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "shipment_bulk_create_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shipment_bulk_create_job_rows" ADD CONSTRAINT "shipment_bulk_create_job_rows_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
