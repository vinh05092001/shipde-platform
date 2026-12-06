-- FEAT-TRK-01 Slice A2b (AC-TRK-01-07): webhook secret version/overlap metadata and idempotency receipts.
-- Additive only: preserves initial v1 verification for existing accounts and never stores plaintext secrets.

ALTER TABLE "carrier_accounts"
    ADD COLUMN "webhook_secret_version" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "webhook_secret_previous_version" INTEGER,
    ADD COLUMN "webhook_secret_previous_expires_at" TIMESTAMPTZ,
    ADD COLUMN "webhook_secret_rotated_at" TIMESTAMPTZ;

ALTER TABLE "carrier_accounts"
    ADD CONSTRAINT "carrier_accounts_webhook_secret_version_check"
    CHECK ("webhook_secret_version" >= 1);

ALTER TABLE "carrier_accounts"
    ADD CONSTRAINT "carrier_accounts_webhook_secret_previous_check"
    CHECK (
        ("webhook_secret_previous_version" IS NULL AND "webhook_secret_previous_expires_at" IS NULL)
        OR (
            "webhook_secret_previous_version" IS NOT NULL
            AND "webhook_secret_previous_version" >= 1
            AND "webhook_secret_previous_version" < "webhook_secret_version"
            AND "webhook_secret_previous_expires_at" IS NOT NULL
        )
    );

-- Support multi-digit version prefixes (v10=..v999999=) alongside existing 64-hex HMAC digests.
ALTER TABLE "carrier_webhook_events"
    ALTER COLUMN "sender_signature" TYPE VARCHAR(76);

-- Idempotent rotation receipts (metadata only; derived secret bytes are never stored).
CREATE TABLE "carrier_webhook_secret_rotations" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "key_hash" CHAR(64) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "version" INTEGER NOT NULL,
    "previous_version" INTEGER,
    "previous_expires_at" TIMESTAMPTZ,
    "rotated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_webhook_secret_rotations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "carrier_webhook_secret_rotations_merchant_id_key_hash_key"
    ON "carrier_webhook_secret_rotations"("merchant_id", "key_hash");

CREATE INDEX "carrier_webhook_secret_rotations_merchant_id_carrier_account_id_rotated_at_idx"
    ON "carrier_webhook_secret_rotations"("merchant_id", "carrier_account_id", "rotated_at");

ALTER TABLE "carrier_webhook_secret_rotations"
    ADD CONSTRAINT "carrier_webhook_secret_rotations_merchant_id_carrier_account_id_fkey"
    FOREIGN KEY ("merchant_id", "carrier_account_id")
    REFERENCES "carrier_accounts"("merchant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "carrier_webhook_secret_rotations"
    ADD CONSTRAINT "carrier_webhook_secret_rotations_version_check"
    CHECK ("version" >= 2);

ALTER TABLE "carrier_webhook_secret_rotations"
    ADD CONSTRAINT "carrier_webhook_secret_rotations_hashes_check"
    CHECK ("key_hash" ~ '^[0-9a-f]{64}$' AND "fingerprint" ~ '^[0-9a-f]{64}$');

ALTER TABLE "carrier_webhook_secret_rotations"
    ADD CONSTRAINT "carrier_webhook_secret_rotations_previous_check"
    CHECK (
        ("previous_version" IS NULL AND "previous_expires_at" IS NULL)
        OR (
            "previous_version" IS NOT NULL
            AND "previous_version" >= 1
            AND "previous_version" < "version"
            AND "previous_expires_at" IS NOT NULL
        )
    );
