-- FEAT-BIL-03 D20: at most one PENDING intent per shop; a checkout is never replaced or superseded.
-- Rows left by the withdrawn D15 SUPERSEDED state, and any extra PENDING rows, become EXPIRED
-- (a closed checkout) before the constraint and the index are tightened. No row is deleted.
UPDATE billing_payment_intents SET status = 'EXPIRED' WHERE status = 'SUPERSEDED';
UPDATE billing_payment_intents p SET status = 'EXPIRED'
WHERE p.status = 'PENDING' AND EXISTS (
  SELECT 1 FROM billing_payment_intents q
  WHERE q.merchant_id = p.merchant_id AND q.status = 'PENDING'
    AND (q.created_at, q.id) > (p.created_at, p.id)
);
ALTER TABLE billing_payment_intents DROP CONSTRAINT billing_payment_intents_status_check;
ALTER TABLE billing_payment_intents ADD CONSTRAINT billing_payment_intents_status_check
  CHECK (status IN ('PENDING','PAID','EXPIRED','MISMATCH','REVIEW'));
CREATE UNIQUE INDEX billing_payment_intents_one_pending_per_shop
  ON billing_payment_intents (merchant_id) WHERE status = 'PENDING';
