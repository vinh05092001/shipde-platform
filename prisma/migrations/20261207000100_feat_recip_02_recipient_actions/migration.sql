-- FEAT-RECIP-02 A1: recipient actions recorded through a recipient tracking link (D2). Additive only.
-- Only hashes of the Idempotency-Key and of the command are stored; instructions are Restricted text.
-- CreateTable
CREATE TABLE "recipient_actions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "link_id" UUID NOT NULL,
    "type" VARCHAR(32) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'RECORDED',
    "delivery_date" DATE,
    "instructions" TEXT,
    "key_hash" CHAR(64) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipient_actions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recipient_actions_type_check" CHECK ("type" IN ('RESCHEDULE', 'DELIVERY_INSTRUCTIONS')),
    CONSTRAINT "recipient_actions_status_check" CHECK ("status" IN ('RECORDED')),
    CONSTRAINT "recipient_actions_payload_check" CHECK (
      ("type" = 'RESCHEDULE' AND "delivery_date" IS NOT NULL AND "instructions" IS NULL)
      OR ("type" = 'DELIVERY_INSTRUCTIONS' AND "delivery_date" IS NULL AND "instructions" IS NOT NULL
        AND char_length("instructions") BETWEEN 1 AND 200)
    ),
    CONSTRAINT "recipient_actions_key_hash_check" CHECK ("key_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "recipient_actions_fingerprint_check" CHECK ("fingerprint" ~ '^[0-9a-f]{64}$')
);

-- CreateIndex
CREATE UNIQUE INDEX "recipient_actions_link_id_key_hash_key" ON "recipient_actions"("link_id", "key_hash");

-- CreateIndex
CREATE INDEX "recipient_actions_merchant_id_shipment_id_created_at_idx" ON "recipient_actions"("merchant_id", "shipment_id", "created_at");

-- AddForeignKey
ALTER TABLE "recipient_actions" ADD CONSTRAINT "recipient_actions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipient_actions" ADD CONSTRAINT "recipient_actions_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipient_actions" ADD CONSTRAINT "recipient_actions_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "recipient_tracking_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;
