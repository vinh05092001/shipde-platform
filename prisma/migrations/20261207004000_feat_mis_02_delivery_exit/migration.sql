-- FEAT-MIS-02 A3b3: record when a tracked shipment leaves DELIVERED.
ALTER TABLE missing_statement_evaluations
  DROP CONSTRAINT missing_statement_evaluations_shape_check,
  ADD CONSTRAINT missing_statement_evaluations_shape_check CHECK (
    sequence >= 1
    AND outcome IN ('NOT_ELIGIBLE', 'ELIGIBLE_WAITING_BATCH', 'BATCH_CLOSED_WAITING_TRANSFER',
      'OVERDUE_MISSING_COD_SUSPECTED', 'VALID_EXCLUSION', 'DATA_INCOMPLETE',
      'STATEMENT_RECEIVED', 'SHIPMENT_NOT_DELIVERED')
    AND (reason_code IS NULL OR reason_code IN ('NO_DELIVERY_TIME', 'NO_SETTLEMENT_POLICY',
      'INVALID_SETTLEMENT_POLICY', 'NO_BATCH_CLOSE'))
    AND ((outcome = 'DATA_INCOMPLETE') = (reason_code IS NOT NULL))
    AND (policy_version_id IS NULL OR char_length(policy_version_id) >= 1)
    AND ((outcome IN ('DATA_INCOMPLETE', 'STATEMENT_RECEIVED', 'SHIPMENT_NOT_DELIVERED')) = (milestone_a IS NULL))
    AND ((milestone_a IS NULL) = (milestone_b IS NULL))
    AND ((milestone_a IS NULL) = (milestone_c IS NULL))
    AND (outcome = 'SHIPMENT_NOT_DELIVERED' OR (outcome = 'STATEMENT_RECEIVED') = has_statement_line)
    AND causes IS NOT NULL
    AND cardinality(causes) BETWEEN 1 AND 3
    AND causes <@ ARRAY['INITIAL', 'TIME', 'DATA', 'POLICY']::TEXT[]
    AND ((sequence = 1) = (causes = ARRAY['INITIAL']::TEXT[]))
    AND (outcome <> 'SHIPMENT_NOT_DELIVERED' OR (sequence > 1 AND causes = ARRAY['DATA']::TEXT[]))
  );

-- Same event ordering as tracking-view.EVENT_ORDER. No event means use the shipment record.
CREATE FUNCTION missing_statement_is_delivered(shipment UUID, recorded_status "ShipmentStatusEnum")
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT COALESCE((
    SELECT e.normalized_status FROM shipment_events e WHERE e.shipment_id = shipment
    ORDER BY e.occurred_at DESC, e.received_at DESC, e.id DESC LIMIT 1
  ), recorded_status) = 'DELIVERED';
$$;

CREATE FUNCTION append_missing_statement_delivery_exit(shop UUID, shipment UUID)
RETURNS SETOF missing_statement_evaluations LANGUAGE plpgsql AS $$
DECLARE
  locked shipments%ROWTYPE;
BEGIN
  SELECT s.* INTO locked FROM shipments s
  WHERE s.merchant_id = shop AND s.id = shipment FOR NO KEY UPDATE;
  -- Query the events after acquiring the same lock used by the application history writer.
  IF NOT FOUND OR missing_statement_is_delivered(locked.id, locked.current_status) THEN
    RETURN;
  END IF;

  RETURN QUERY
    INSERT INTO missing_statement_evaluations (id, merchant_id, shipment_id, sequence, evaluated_at,
      outcome, policy_version_id, delivered_at, has_statement_line, valid_exclusion, causes)
    SELECT gen_random_uuid(), shop, shipment, last.sequence + 1,
      GREATEST(clock_timestamp(), last.evaluated_at), 'SHIPMENT_NOT_DELIVERED', last.policy_version_id,
      locked.delivered_at, last.has_statement_line, last.valid_exclusion, ARRAY['DATA']::TEXT[]
    FROM (
      SELECT e.* FROM missing_statement_evaluations e
      WHERE e.merchant_id = shop AND e.shipment_id = shipment
      ORDER BY e.sequence DESC LIMIT 1
    ) last
    WHERE last.outcome <> 'SHIPMENT_NOT_DELIVERED'
    RETURNING *;
END;
$$;

CREATE FUNCTION record_missing_statement_event_exits() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  affected RECORD;
BEGIN
  -- Read the final canonical event after a batch, once per shipment in lock order.
  FOR affected IN
    SELECT DISTINCT s.merchant_id, s.id FROM inserted_shipment_events e
    JOIN shipments s ON s.id = e.shipment_id
    WHERE e.normalized_status <> 'DELIVERED'
    ORDER BY s.merchant_id, s.id
  LOOP
    PERFORM append_missing_statement_delivery_exit(affected.merchant_id, affected.id);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER missing_statement_tracking_exit AFTER INSERT ON shipment_events
  REFERENCING NEW TABLE AS inserted_shipment_events FOR EACH STATEMENT
  EXECUTE FUNCTION record_missing_statement_event_exits();

CREATE FUNCTION record_missing_statement_status_exit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM append_missing_statement_delivery_exit(NEW.merchant_id, NEW.id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER missing_statement_recorded_exit AFTER UPDATE OF current_status ON shipments
  FOR EACH ROW WHEN (OLD.current_status = 'DELIVERED' AND NEW.current_status <> 'DELIVERED')
  EXECUTE FUNCTION record_missing_statement_status_exit();
