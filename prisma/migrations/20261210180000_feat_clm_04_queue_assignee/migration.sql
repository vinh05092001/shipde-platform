-- Existing claims remain unassigned. The composite reference excludes users from other shops.
CREATE UNIQUE INDEX "users_merchant_id_id_key" ON "users" ("merchant_id", "id");
ALTER TABLE "claims" ADD COLUMN "assigned_to" UUID;
ALTER TABLE "claims" ADD CONSTRAINT "claims_merchant_id_assigned_to_fkey"
    FOREIGN KEY ("merchant_id", "assigned_to") REFERENCES "users" ("merchant_id", "id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;
