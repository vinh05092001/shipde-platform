CREATE TABLE "viettel_post_status_events" (
  "id" UUID PRIMARY KEY,
  "merchant_id" UUID NOT NULL,
  "carrier_account_id" UUID NOT NULL,
  "environment" VARCHAR(16) NOT NULL CHECK ("environment" IN ('sandbox', 'production')),
  "waybill" VARCHAR(64) NOT NULL,
  "client_reference" VARCHAR(64),
  "projected" BOOLEAN NOT NULL DEFAULT FALSE,
  "raw_status" VARCHAR(3) NOT NULL CHECK ("raw_status" ~ '^[0-9]{3}$'),
  "occurred_at" TIMESTAMPTZ(3) NOT NULL,
  FOREIGN KEY ("merchant_id", "carrier_account_id")
    REFERENCES "carrier_accounts" ("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "vtp_order_scan_key" ON "viettel_post_status_events"
  ("merchant_id", "carrier_account_id", "environment", "waybill", "occurred_at", "raw_status");
CREATE INDEX "vtp_client_ref_idx" ON "viettel_post_status_events"
  ("merchant_id", "carrier_account_id", "environment", "client_reference");

-- Publish the unambiguous partner-console mappings from the evidence date forward.
WITH version AS (
  INSERT INTO tracking_status_mapping_versions (id, carrier_code, version, effective_from, source, evidence_ref)
  VALUES (gen_random_uuid(), 'VIETTEL_POST', 'VTP-2026-12-09', '2026-12-09T00:00:00+07:00',
          'Viettel Post partner console', 'FEAT-CAR-12; partner2.viettelpost.vn')
  RETURNING id, version, source, evidence_ref, effective_from, carrier_code
), entries AS (
  INSERT INTO tracking_status_mappings (id,version_id,raw_status,canonical_status)
  SELECT gen_random_uuid(), version.id, s.raw, s.canonical FROM version CROSS JOIN
    (VALUES ('102','READY_TO_PICK'), ('104','PICKING'), ('105','PICKED'), ('107','CANCELLED'),
            ('200','IN_TRANSIT'), ('300','IN_TRANSIT'), ('400','IN_TRANSIT'),
            ('500','OUT_FOR_DELIVERY'), ('501','DELIVERED'), ('503','CANCELLED'),
            ('504','RETURNED'),
            ('509','IN_TRANSIT'), ('515','RETURNING')) AS s(raw,canonical)
  RETURNING id
)
INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, new_value, reason)
SELECT gen_random_uuid(), 'system:migration', 'TRACKING_STATUS_MAPPING_VERSION_PUBLISHED',
  'TrackingStatusMappingVersion', id::text, to_jsonb(version) || jsonb_build_object('entry_count',(SELECT count(*) FROM entries)),
  'migration:20261209423000_feat_car_12_viettel_post_status' FROM version;
