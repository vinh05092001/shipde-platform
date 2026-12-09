-- FEAT-ADM-07 (D7): platform admin security operations on a shop. Additive only.
ALTER TABLE "merchants"
  ADD COLUMN "require_mfa_all_staff" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "security_version" INTEGER NOT NULL DEFAULT 0 CHECK ("security_version" >= 0);

ALTER TABLE "users" ADD COLUMN "mfa_enrollment_required_at" TIMESTAMPTZ;

-- D2: the platform's record of a security operation is immutable.
CREATE FUNCTION protect_shop_security_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Shop security history is immutable' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER shop_security_audit_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW WHEN (OLD.action LIKE 'shop.security.%')
  EXECUTE FUNCTION protect_shop_security_audit();
