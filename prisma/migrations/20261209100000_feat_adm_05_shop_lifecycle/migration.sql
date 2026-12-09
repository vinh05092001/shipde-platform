-- FEAT-ADM-05 D1/D2: a constrained shop lifecycle next to the legacy free-text merchants.status.
CREATE TYPE "ShopLifecycleState" AS ENUM ('ACTIVE', 'RESTRICTED', 'SUSPENDED', 'CLOSED');

ALTER TABLE "merchants"
  ADD COLUMN "lifecycle_state" "ShopLifecycleState" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "lifecycle_version" INTEGER NOT NULL DEFAULT 0 CHECK ("lifecycle_version" >= 0);

-- Legacy status -> lifecycle state (documented in FEAT-ADM-05.md "Status mapping"). Unknown
-- non-active text was never "active" to any reader, so it lands in the mildest blocking state.
UPDATE "merchants" SET "lifecycle_state" = CASE
  WHEN lower(btrim("status")) = 'active' THEN 'ACTIVE'
  WHEN lower(btrim("status")) IN ('restricted', 'limited') THEN 'RESTRICTED'
  WHEN lower(btrim("status")) IN ('suspended', 'paused', 'inactive', 'disabled', 'blocked', 'locked', 'frozen', 'on_hold') THEN 'SUSPENDED'
  WHEN lower(btrim("status")) IN ('closed', 'deleted', 'terminated', 'archived', 'cancelled', 'canceled') THEN 'CLOSED'
  ELSE 'RESTRICTED'
END::"ShopLifecycleState";

-- Keep the original text in the platform audit trail before the mirror is normalised.
INSERT INTO "audit_logs" ("id", "merchant_id", "user_id", "actor", "action", "entity_type", "entity_id", "old_value", "new_value", "reason", "created_at")
SELECT gen_random_uuid(), NULL, NULL, 'system:migration', 'shop.lifecycle_changed', 'shop_lifecycle', "id"::text,
  jsonb_build_object('status', "status"),
  jsonb_build_object('state', "lifecycle_state"::text, 'version', 0, 'note', 'Chuyển từ trạng thái cũ'),
  'PLATFORM_REVIEW', CURRENT_TIMESTAMP
FROM "merchants"
WHERE "status" IS DISTINCT FROM lower("lifecycle_state"::text);

UPDATE "merchants" SET "status" = lower("lifecycle_state"::text)
WHERE "status" IS DISTINCT FROM lower("lifecycle_state"::text);

-- Lifecycle history is immutable (D2).
CREATE FUNCTION protect_shop_lifecycle_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Shop lifecycle history is immutable' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER shop_lifecycle_audit_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW WHEN (OLD.action = 'shop.lifecycle_changed')
  EXECUTE FUNCTION protect_shop_lifecycle_audit();
