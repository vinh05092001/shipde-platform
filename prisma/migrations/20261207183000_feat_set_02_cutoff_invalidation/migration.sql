-- Keep the first cutoff whose locked evidence no longer agrees with the shipment ledger.
CREATE TABLE settlement_cutoff_invalidations (
  merchant_id UUID NOT NULL,
  carrier_account_id UUID NOT NULL,
  invalid_from TIMESTAMPTZ NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (merchant_id, carrier_account_id),
  CONSTRAINT settlement_cutoff_invalidations_scope_fkey
    FOREIGN KEY (merchant_id, carrier_account_id)
    REFERENCES settlement_opening_carries (merchant_id, carrier_account_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);
