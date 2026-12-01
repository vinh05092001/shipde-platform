CREATE TYPE "SupportRequestStatusEnum" AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING_FOR_SHOP', 'RESOLVED');
CREATE TYPE "SupportContextTypeEnum" AS ENUM ('NONE', 'ORDER', 'SHIPMENT', 'STATEMENT', 'CLAIM', 'DISCREPANCY');

CREATE TABLE "support_requests" (
    "id" UUID PRIMARY KEY,
    "merchant_id" UUID NOT NULL REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "creator_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "subject" VARCHAR(200) NOT NULL,
    "description" TEXT NOT NULL,
    "status" "SupportRequestStatusEnum" NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "context_type" "SupportContextTypeEnum" NOT NULL DEFAULT 'NONE',
    "context_id" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX "support_requests_merchant_id_id_key" ON "support_requests" ("merchant_id", "id");

CREATE TABLE "support_create_replays" (
    "merchant_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "request_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    PRIMARY KEY ("merchant_id", "idempotency_key"),
    FOREIGN KEY ("merchant_id", "request_id") REFERENCES "support_requests"("merchant_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "support_requests_merchant_id_status_idx" ON "support_requests" ("merchant_id", "status");
CREATE INDEX "support_requests_merchant_id_created_at_idx" ON "support_requests" ("merchant_id", "created_at");
CREATE INDEX "support_requests_context_type_context_id_idx" ON "support_requests" ("context_type", "context_id");
