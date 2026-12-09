-- FEAT-BIL-03 D9: judge a payment deadline on the bank transaction time, not the webhook arrival.
ALTER TABLE billing_bank_transactions
  ADD COLUMN transaction_date TIMESTAMPTZ,
  ADD COLUMN transaction_date_fallback BOOLEAN NOT NULL DEFAULT FALSE;
