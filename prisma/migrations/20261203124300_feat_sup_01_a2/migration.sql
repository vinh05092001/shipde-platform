-- FEAT-SUP-01 A2: shop replies on the support thread. Additive only.
CREATE TABLE "support_replies" (
    "id" UUID PRIMARY KEY,
    "merchant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "author_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "author_role" VARCHAR(16) NOT NULL,
    "message" TEXT NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY ("merchant_id", "request_id") REFERENCES "support_requests"("merchant_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    -- SHIPDE_OPERATOR is reserved for operator replies in a later slice.
    CONSTRAINT "support_replies_author_role_check" CHECK ("author_role" IN ('SHOP', 'SHIPDE_OPERATOR')),
    CONSTRAINT "support_replies_message_check"
      CHECK (char_length("message") BETWEEN 1 AND 5000 AND btrim("message") <> ''),
    CONSTRAINT "support_replies_idempotency_key_check"
      CHECK (char_length("idempotency_key") BETWEEN 16 AND 128 AND btrim("idempotency_key") <> ''),
    CONSTRAINT "support_replies_request_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "support_replies_request_id_author_id_idempotency_key_key"
  ON "support_replies" ("request_id", "author_id", "idempotency_key");
CREATE INDEX "support_replies_merchant_id_request_id_created_at_idx"
  ON "support_replies" ("merchant_id", "request_id", "created_at");
