CREATE TABLE "form_drafts" (
    "merchant_id" UUID NOT NULL REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "form_key" VARCHAR(64) NOT NULL,
    "fields" JSONB NOT NULL,
    "version" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    PRIMARY KEY ("merchant_id", "user_id", "form_key")
);

CREATE INDEX "form_drafts_expires_at_idx" ON "form_drafts" ("expires_at");
