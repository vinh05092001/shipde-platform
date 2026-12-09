CREATE TABLE tracking_poll_permits (
    carrier_code "CarrierCodeEnum" NOT NULL,
    slot INTEGER NOT NULL CHECK (slot >= 0),
    token UUID,
    available_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (carrier_code, slot)
);
