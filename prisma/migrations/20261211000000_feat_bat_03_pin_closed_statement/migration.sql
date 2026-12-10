BEGIN;

ALTER TABLE "settlement_batches" ADD COLUMN "closed_statement_import_id" UUID;

-- Historical cutoff: import creation is the staged revision timestamp available in existing data.
-- A null pin means the reference did not have a staged revision at close; never read through it.
UPDATE settlement_batches b
SET closed_statement_import_id = (
  SELECT i.id FROM carrier_statement_imports i
  WHERE i.merchant_id = b.merchant_id AND i.carrier_account_id = b.carrier_account_id
    AND i.status = 'STAGED' AND i.created_at <= p.closed_at
    AND EXISTS (
      SELECT 1 FROM carrier_statement_import_lines l
      WHERE l.import_id = i.id AND l.merchant_id = i.merchant_id
        AND l.batch_ref = b.external_batch_ref AND l.status <> 'ERROR')
  ORDER BY i.revision DESC
  LIMIT 1)
FROM audit_periods p
WHERE p.merchant_id = b.merchant_id AND p.id = b.period_id AND p.status = 'CLOSED';

-- Defer the check so shop deletion can cascade through both periods and imports.
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_closed_statement_import_fkey"
  FOREIGN KEY ("closed_statement_import_id", "merchant_id")
  REFERENCES "carrier_statement_imports" ("id", "merchant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

COMMIT;
