-- FEAT-BIL-03 D20: a recorded external refund does not settle a receipt or pay for a term.
BEGIN;
ALTER TABLE billing_bank_transactions
  ADD COLUMN refunded_at TIMESTAMPTZ,
  ADD COLUMN refund_evidence_reference VARCHAR(128),
  ADD COLUMN refund_reason VARCHAR(240),
  ADD CONSTRAINT billing_bank_transactions_refund_check CHECK (
    (refunded_at IS NULL AND refund_evidence_reference IS NULL AND refund_reason IS NULL)
    OR
    (refunded_at IS NOT NULL AND NOT settled AND intent_id IS NOT NULL
      AND refund_evidence_reference IS NOT NULL AND btrim(refund_evidence_reference) <> ''
      AND refund_reason IS NOT NULL AND btrim(refund_reason) <> '')
  );

CREATE INDEX billing_bank_transactions_held_intent_idx
  ON billing_bank_transactions (intent_id) WHERE NOT settled AND refunded_at IS NULL;

ALTER TABLE billing_payment_intents DROP CONSTRAINT billing_payment_intents_status_check;
ALTER TABLE billing_payment_intents ADD CONSTRAINT billing_payment_intents_status_check
  CHECK (status IN ('PENDING','PAID','EXPIRED','MISMATCH','REVIEW','REFUNDED'));
COMMIT;
