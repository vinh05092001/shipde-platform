-- FEAT-RECIP-01 A1: protected recipient tracking links (D2). Additive only.
-- The token itself is never stored: only its SHA-256 (64 lowercase hex characters).
-- CreateTable
CREATE TABLE "recipient_tracking_links" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipient_tracking_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recipient_tracking_links_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "recipient_tracking_links_expiry_check" CHECK ("expires_at" > "created_at"),
    CONSTRAINT "recipient_tracking_links_revoked_check"
      CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at")
);

-- CreateIndex
CREATE UNIQUE INDEX "recipient_tracking_links_token_hash_key" ON "recipient_tracking_links"("token_hash");

-- CreateIndex
CREATE INDEX "recipient_tracking_links_merchant_id_shipment_id_idx" ON "recipient_tracking_links"("merchant_id", "shipment_id");

-- AddForeignKey
ALTER TABLE "recipient_tracking_links" ADD CONSTRAINT "recipient_tracking_links_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipient_tracking_links" ADD CONSTRAINT "recipient_tracking_links_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
