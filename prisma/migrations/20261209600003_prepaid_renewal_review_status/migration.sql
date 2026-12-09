-- FEAT-BIL-03 D15/D16: a checkout closed by another settled payment (SUPERSEDED) and an exact
-- payment held for platform review (REVIEW) are stored intent states.
ALTER TABLE billing_payment_intents DROP CONSTRAINT billing_payment_intents_status_check;
ALTER TABLE billing_payment_intents ADD CONSTRAINT billing_payment_intents_status_check
  CHECK (status IN ('PENDING','PAID','EXPIRED','MISMATCH','SUPERSEDED','REVIEW'));
