BEGIN;

-- Old receipts and inserts from older replicas immediately become pending work.
ALTER TABLE carrier_webhook_events
  ADD COLUMN status varchar(16) NOT NULL DEFAULT 'PENDING',
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN claim_token uuid,
  ADD COLUMN processed_at timestamptz,
  ADD COLUMN last_error varchar(48),
  ALTER COLUMN raw_body DROP NOT NULL,
  ADD CONSTRAINT carrier_webhook_processing_state_check CHECK (
    (status IN ('PENDING', 'FAILED') AND processed_at IS NULL AND raw_body IS NOT NULL)
    OR (status IN ('PROCESSED', 'UNMAPPED', 'DEAD_LETTER') AND processed_at IS NOT NULL)
  ),
  ADD CONSTRAINT carrier_webhook_error_code_check CHECK (last_error IS NULL OR last_error IN (
    'NO_PAYLOAD_ADAPTER', 'NO_EFFECTIVE_VERSION', 'RAW_STATUS_NOT_MAPPED',
    'INVALID_PAYLOAD', 'SHIPMENT_NOT_FOUND', 'PROCESSING_ERROR'
  ));

CREATE INDEX carrier_webhook_events_due_idx ON carrier_webhook_events(next_attempt_at, id)
  WHERE status IN ('PENDING', 'FAILED');
CREATE INDEX carrier_webhook_events_retention_idx ON carrier_webhook_events(processed_at, id)
  WHERE processed_at IS NOT NULL AND raw_body IS NOT NULL;

-- Signed evidence remains immutable. Only a terminal receipt may lose its original bytes.
DROP TRIGGER trg_carrier_webhook_events_append_only ON carrier_webhook_events;
CREATE TRIGGER trg_carrier_webhook_events_append_only
  BEFORE UPDATE OF id, merchant_id, carrier_account_id, dedupe_key, provider_event_id,
    body_sha256, signed_at, received_at, timestamp_text, sender_signature ON carrier_webhook_events
  FOR EACH ROW EXECUTE FUNCTION carrier_webhook_events_append_only();
CREATE TRIGGER trg_carrier_webhook_raw_body
  BEFORE UPDATE OF raw_body ON carrier_webhook_events FOR EACH ROW
  WHEN (OLD.processed_at IS NULL OR NEW.raw_body IS NOT NULL)
  EXECUTE FUNCTION carrier_webhook_events_append_only();

COMMIT;
