-- FEAT-SEC-02 C1: a support grant is read-only unless the shop explicitly allows writes (D9).
-- Additive: every existing grant becomes READ_ONLY, the safer reading of a consent given before scopes existed.
ALTER TABLE "support_access_grants"
  ADD COLUMN "scope" VARCHAR(16) NOT NULL DEFAULT 'READ_ONLY';

ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_scope_check" CHECK (
  "scope" IN ('READ_ONLY', 'READ_WRITE')
);

-- The shop owner's list of requests made under its grants (D11) reads by shop, action and time.
CREATE INDEX "audit_logs_merchant_id_action_created_at_idx"
  ON "audit_logs" ("merchant_id", "action", "created_at");
