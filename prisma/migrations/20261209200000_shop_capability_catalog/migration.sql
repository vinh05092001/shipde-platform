-- FEAT-ADM-06 (D3, D4, D5): the capability catalog, override expiry and per-shop resource limits.
-- FEAT-ADM-04's migration stays untouched; its single-capability CHECKs are relaxed here.
ALTER TABLE "product_capabilities" DROP CONSTRAINT IF EXISTS "product_capabilities_id_check";
ALTER TABLE "product_capabilities" DROP CONSTRAINT IF EXISTS "product_capabilities_default_enabled_check";
ALTER TABLE "product_capabilities" ADD CONSTRAINT "product_capabilities_catalog_check" CHECK (
  "id" IN (
    'CARRIER_PERFORMANCE_READ',
    'COD_BANK_RECONCILIATION',
    'AUTO_ROUTING',
    'BULK_IMPORT',
    'DATA_EXPORT',
    'CLAIMS'
  )
);

-- D3: every capability defaults to enabled for existing and new shops.
INSERT INTO "product_capabilities" ("id", "default_enabled") VALUES
  ('CARRIER_PERFORMANCE_READ', true),
  ('COD_BANK_RECONCILIATION', true),
  ('AUTO_ROUTING', true),
  ('BULK_IMPORT', true),
  ('DATA_EXPORT', true),
  ('CLAIMS', true)
ON CONFLICT ("id") DO NOTHING;

-- D4: an override may lapse; after effective_until the capability default applies again.
ALTER TABLE "shop_entitlements" ADD COLUMN "effective_until" TIMESTAMPTZ;

-- D5: nullable means unlimited. A missing row is version 0 with every limit NULL.
CREATE TABLE "shop_limits" (
  "merchant_id" UUID PRIMARY KEY REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "max_active_users" INTEGER CHECK ("max_active_users" >= 0),
  "max_warehouses" INTEGER CHECK ("max_warehouses" >= 0),
  "max_branches" INTEGER CHECK ("max_branches" >= 0),
  "max_carrier_accounts" INTEGER CHECK ("max_carrier_accounts" >= 0),
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER shop_limits_audit_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW WHEN (OLD.action = 'shop.limits_changed')
  EXECUTE FUNCTION protect_shop_entitlement_audit();
