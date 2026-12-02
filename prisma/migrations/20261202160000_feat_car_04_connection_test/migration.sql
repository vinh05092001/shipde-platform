-- FEAT-CAR-04 A1: connection test outcome on the durable verification request. Additive only.
-- Existing rows are connect receipts (operation CONNECT) with no recorded outcome.
ALTER TABLE "carrier_test_requests" ADD COLUMN     "operation" VARCHAR(16) NOT NULL DEFAULT 'CONNECT',
ADD COLUMN     "checked_at" TIMESTAMPTZ,
ADD COLUMN     "latency_ms" INTEGER,
ADD COLUMN     "error_code" VARCHAR(48),
ADD COLUMN     "capabilities" VARCHAR(32)[] DEFAULT ARRAY[]::VARCHAR(32)[],
ADD COLUMN     "account_status" VARCHAR(16);

-- CreateIndex
CREATE INDEX "carrier_test_requests_account_operation_idx" ON "carrier_test_requests"("merchant_id", "account_id", "operation", "created_at");
