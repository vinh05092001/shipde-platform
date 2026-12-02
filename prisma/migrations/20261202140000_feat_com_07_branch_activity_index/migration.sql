-- FEAT-COM-07 A1: branch history reads match the audit entity ID case-insensitively.
-- Older branch writers stored the request UUID as typed, so committed rows can carry any
-- letter case. This additive expression index lets the read seek lower(entity_id) and walk
-- created_at/id in page order. Audit rows are not modified.
CREATE INDEX "audit_logs_merchant_entity_lower_created_idx"
  ON "audit_logs" ("merchant_id", "entity_type", lower("entity_id"), "created_at" DESC, "id" DESC);
