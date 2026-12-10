-- FEAT-BNK-03: retain successful allocation command receipts independently of live links.
CREATE TABLE "bank_allocation_commands" (
    "merchant_id" UUID NOT NULL,
    "bank_line_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "result_snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_allocation_commands_pkey" PRIMARY KEY ("merchant_id", "idempotency_key")
);

CREATE INDEX "bank_allocation_commands_bank_line_id_merchant_id_idx"
    ON "bank_allocation_commands"("bank_line_id", "merchant_id");

ALTER TABLE "bank_allocation_commands" ADD CONSTRAINT "bank_allocation_commands_bank_line_id_merchant_id_fkey"
    FOREIGN KEY ("bank_line_id", "merchant_id")
    REFERENCES "bank_statement_import_lines"("id", "merchant_id")
    ON DELETE CASCADE ON UPDATE CASCADE;
