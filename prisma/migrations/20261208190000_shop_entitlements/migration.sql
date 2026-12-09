CREATE TABLE "product_capabilities" (
  "id" VARCHAR(64) PRIMARY KEY CHECK ("id" = 'CARRIER_PERFORMANCE_READ'),
  "default_enabled" BOOLEAN NOT NULL CHECK ("default_enabled")
);

INSERT INTO "product_capabilities" ("id", "default_enabled") VALUES ('CARRIER_PERFORMANCE_READ', true);

CREATE TABLE "shop_entitlements" (
  "merchant_id" UUID NOT NULL REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "capability_id" VARCHAR(64) NOT NULL REFERENCES "product_capabilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "enabled" BOOLEAN NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("merchant_id", "capability_id")
);

CREATE FUNCTION protect_shop_entitlement_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Shop entitlement history is immutable' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER shop_entitlement_audit_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW WHEN (OLD.action = 'shop.entitlement_changed')
  EXECUTE FUNCTION protect_shop_entitlement_audit();
