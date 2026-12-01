-- FEAT-COM-03: bulk action batches (idempotency and outcome per request).
-- The branches and warehouses tables already come from FEAT-ORG-02 and FEAT-WH-01.

CREATE TABLE IF NOT EXISTS "bulk_action_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "entity_type" VARCHAR(64) NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "idempotency_key" VARCHAR(255),
    "request_hash" VARCHAR(64),
    "status" VARCHAR(32) NOT NULL DEFAULT 'COMPLETED',
    "total_count" INTEGER NOT NULL,
    "success_count" INTEGER NOT NULL,
    "failure_count" INTEGER NOT NULL,
    "results" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bulk_action_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bulk_action_batches_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "bulk_action_batches_merchant_id_idempotency_key_key" ON "bulk_action_batches"("merchant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "bulk_action_batches_merchant_id_entity_type_action_idx" ON "bulk_action_batches"("merchant_id", "entity_type", "action");
CREATE INDEX IF NOT EXISTS "bulk_action_batches_merchant_id_created_at_idx" ON "bulk_action_batches"("merchant_id", "created_at");
