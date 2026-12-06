CREATE TYPE "SettlementOpeningCarrySourceKind" AS ENUM (
  'PRIOR_CARRIER_CLOSE', 'CARRIER_NEW_ACCOUNT_CONFIRMATION'
);

ALTER TABLE settlement_opening_carries
  ADD COLUMN source_kind "SettlementOpeningCarrySourceKind" NOT NULL DEFAULT 'PRIOR_CARRIER_CLOSE',
  ADD CONSTRAINT settlement_opening_carries_source_kind_check CHECK (
    source_kind <> 'CARRIER_NEW_ACCOUNT_CONFIRMATION' OR opening_carry_vnd = 0
  );
