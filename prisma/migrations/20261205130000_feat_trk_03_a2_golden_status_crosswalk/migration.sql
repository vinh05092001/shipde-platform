-- FEAT-TRK-03 A2 (D13): publish the FEAT-CAR-01 golden status crosswalk (CATALOG-2026-10-31,
-- HUMAN-DECISION-FEAT-CAR-01-2026-10-31) as the first GHN and GHTK mapping versions. Data only:
-- no table, column or constraint changes. Entries are exactly the catalog's MAPPED STATUS rows;
-- GHTK '13' (compensation) is absent, so it resolves UNMAPPED. Viettel Post and J&T get no
-- version (the catalog maps none of their statuses). The versions start at the first storable
-- instant: no earlier evidenced version exists, so this baseline reads every earlier event, and
-- every later change is an operator publication that may not start in the past (D11).
INSERT INTO "tracking_status_mapping_versions" ("id", "carrier_code", "version", "effective_from", "source", "evidence_ref")
VALUES
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'GHN', 'CAR-01-2026-10-31', '0001-01-01T00:00:00Z', 'FEAT-CAR-01 golden crosswalk', 'CATALOG-2026-10-31; HUMAN-DECISION-FEAT-CAR-01-2026-10-31'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', 'GHTK', 'CAR-01-2026-10-31', '0001-01-01T00:00:00Z', 'FEAT-CAR-01 golden crosswalk', 'CATALOG-2026-10-31; HUMAN-DECISION-FEAT-CAR-01-2026-10-31');

INSERT INTO "tracking_status_mappings" ("id", "version_id", "raw_status", "canonical_status")
SELECT gen_random_uuid(), v."version_id"::uuid, v."raw_status", v."canonical_status"
FROM (VALUES
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'ready_to_pick', 'READY_TO_PICK'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'picking', 'PICKING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'money_collect_picking', 'PICKING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'picked', 'PICKED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'storing', 'IN_TRANSIT'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'sorting', 'IN_TRANSIT'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'transporting', 'IN_TRANSIT'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'delivering', 'OUT_FOR_DELIVERY'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'money_collect_delivering', 'OUT_FOR_DELIVERY'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'delivered', 'DELIVERED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'delivery_fail', 'DELIVERY_FAILED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'waiting_to_return', 'RETURNING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'return', 'RETURNING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'returned', 'RETURNED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'cancel', 'CANCELLED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'lost', 'LOST'),
    ('b3a2c0de-7c03-4a2a-8000-000000000001', 'damage', 'DAMAGED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '1', 'READY_TO_PICK'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '2', 'PICKING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '3', 'IN_TRANSIT'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '4', 'OUT_FOR_DELIVERY'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '5', 'DELIVERED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '6', 'DELIVERED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '7', 'DELIVERY_FAILED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '8', 'DELIVERY_FAILED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '9', 'DELIVERY_FAILED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '10', 'RETURNING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '11', 'RETURNING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '12', 'IN_TRANSIT'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '20', 'RETURNING'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '21', 'RETURNED'),
    ('b3a2c0de-7c03-4a2a-8000-000000000002', '-1', 'CANCELLED')
) AS v("version_id", "raw_status", "canonical_status");

-- D12: each published version has its platform audit row (no shop, system actor).
INSERT INTO "audit_logs" ("id", "merchant_id", "user_id", "actor", "action", "entity_type", "entity_id", "new_value", "reason")
SELECT gen_random_uuid(), NULL, NULL, 'system:migration', 'TRACKING_STATUS_MAPPING_VERSION_PUBLISHED', 'TrackingStatusMappingVersion', v."id"::text,
    jsonb_build_object(
        'carrier_code', v."carrier_code"::text,
        'version', v."version",
        'effective_from', '0001-01-01T00:00:00.000Z',
        'source', v."source",
        'evidence_ref', v."evidence_ref",
        'entry_count', (SELECT count(*) FROM "tracking_status_mappings" m WHERE m."version_id" = v."id")
    ),
    'migration:20261205130000_feat_trk_03_a2_golden_status_crosswalk'
FROM "tracking_status_mapping_versions" v
WHERE v."id" IN ('b3a2c0de-7c03-4a2a-8000-000000000001', 'b3a2c0de-7c03-4a2a-8000-000000000002');
