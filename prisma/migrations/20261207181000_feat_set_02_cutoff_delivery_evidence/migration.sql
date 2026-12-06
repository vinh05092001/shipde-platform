-- Older locked decisions predate delivery evidence at B and retain their original facts.
ALTER TABLE settlement_cutoff_members
  ADD COLUMN delivered_at TIMESTAMPTZ,
  ADD COLUMN delivery_status_event_id UUID,
  ADD CONSTRAINT settlement_cutoff_members_delivery_evidence_check CHECK (
    (delivered_at IS NULL OR delivered_at <= eligible_at)
    AND (delivery_status_event_id IS NULL OR delivered_at IS NOT NULL)
  );
