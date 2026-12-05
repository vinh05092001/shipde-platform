-- FEAT-COM-02 A2: saved list views owned per tenant, user and list (D8, D13). Additive only.
-- CreateTable
CREATE TABLE "saved_list_views" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "list_key" VARCHAR(64) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "query" JSONB NOT NULL,
    "columns" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "saved_list_views_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saved_list_views_merchant_id_user_id_list_key_created_at_idx" ON "saved_list_views"("merchant_id", "user_id", "list_key", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "saved_list_views_merchant_id_user_id_list_key_name_key" ON "saved_list_views"("merchant_id", "user_id", "list_key", "name");

-- AddForeignKey
ALTER TABLE "saved_list_views" ADD CONSTRAINT "saved_list_views_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_list_views" ADD CONSTRAINT "saved_list_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Closed list keys and value shapes (D14, D15). The API validates contents against the list policy.
ALTER TABLE "saved_list_views" ADD CONSTRAINT "saved_list_views_values_check" CHECK (
  "list_key" IN ('warehouses')
  AND char_length("name") BETWEEN 1 AND 80
  AND btrim("name") <> ''
  AND jsonb_typeof("query") = 'object'
  AND jsonb_typeof("columns") = 'array'
);
