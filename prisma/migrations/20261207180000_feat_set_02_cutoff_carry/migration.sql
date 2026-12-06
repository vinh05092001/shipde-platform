-- FEAT-SET-02 A3: expected account/cutoff decisions, independent of reported statement batches.
CREATE TABLE settlement_opening_carries (
  id UUID PRIMARY KEY,
  merchant_id UUID NOT NULL,
  carrier_account_id UUID NOT NULL,
  first_cutoff TIMESTAMPTZ NOT NULL,
  opening_carry_vnd BIGINT NOT NULL CHECK (opening_carry_vnd BETWEEN 0 AND 9007199254740991),
  source_reference VARCHAR(512) NOT NULL CHECK (btrim(source_reference) <> ''),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by UUID,
  approved_at TIMESTAMPTZ,
  UNIQUE (merchant_id, carrier_account_id),
  FOREIGN KEY (merchant_id, carrier_account_id) REFERENCES carrier_accounts (merchant_id, id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK (created_by <> approved_by)
);

ALTER TABLE settlement_threshold_versions
  ADD CONSTRAINT settlement_threshold_scope_id_key UNIQUE (merchant_id, carrier_account_id, id);

CREATE TABLE settlement_cutoffs (
  merchant_id UUID NOT NULL,
  carrier_account_id UUID NOT NULL,
  cutoff TIMESTAMPTZ NOT NULL,
  predecessor_cutoff TIMESTAMPTZ,
  threshold_version_id UUID NOT NULL,
  minimum_remittance_vnd BIGINT NOT NULL CHECK (minimum_remittance_vnd >= 0),
  opening_carry_vnd BIGINT NOT NULL CHECK (opening_carry_vnd >= 0),
  expected_cod_vnd BIGINT NOT NULL CHECK (expected_cod_vnd >= 0),
  closing_carry_vnd BIGINT NOT NULL CHECK (closing_carry_vnd >= 0),
  held BOOLEAN NOT NULL,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (merchant_id, carrier_account_id, cutoff),
  CONSTRAINT settlement_cutoffs_scope_predecessor_key
    UNIQUE (merchant_id, carrier_account_id, predecessor_cutoff),
  FOREIGN KEY (merchant_id, carrier_account_id)
    REFERENCES settlement_opening_carries (merchant_id, carrier_account_id) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (merchant_id, carrier_account_id, threshold_version_id)
    REFERENCES settlement_threshold_versions (merchant_id, carrier_account_id, id)
    ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT settlement_cutoffs_scope_predecessor_fkey FOREIGN KEY (merchant_id, carrier_account_id, predecessor_cutoff)
    REFERENCES settlement_cutoffs (merchant_id, carrier_account_id, cutoff),
  CHECK (predecessor_cutoff < cutoff),
  CHECK (expected_cod_vnd::numeric + opening_carry_vnd <= 9007199254740991),
  CHECK (held = (expected_cod_vnd::numeric + opening_carry_vnd < minimum_remittance_vnd)),
  CHECK (closing_carry_vnd = CASE WHEN held THEN expected_cod_vnd::numeric + opening_carry_vnd ELSE 0 END)
);

CREATE TABLE settlement_cutoff_members (
  merchant_id UUID NOT NULL,
  carrier_account_id UUID NOT NULL,
  shipment_id UUID NOT NULL,
  cutoff TIMESTAMPTZ NOT NULL,
  policy_version_id UUID NOT NULL,
  eligible_at TIMESTAMPTZ NOT NULL,
  transfer_due_at TIMESTAMPTZ NOT NULL,
  expected_cod_vnd BIGINT NOT NULL CHECK (expected_cod_vnd BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (merchant_id, carrier_account_id, shipment_id),
  FOREIGN KEY (merchant_id, carrier_account_id, cutoff)
    REFERENCES settlement_cutoffs (merchant_id, carrier_account_id, cutoff)
    ON DELETE CASCADE ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CHECK (eligible_at < cutoff AND cutoff < transfer_due_at)
);

CREATE INDEX settlement_cutoff_members_scope_cutoff_idx
  ON settlement_cutoff_members (merchant_id, carrier_account_id, cutoff);
CREATE INDEX shipments_settlement_cohort_idx ON shipments (merchant_id, carrier_account_id, id);

CREATE FUNCTION lock_settlement_cohort_account(shop UUID, account UUID) RETURNS void LANGUAGE sql AS $$
  SELECT FROM carrier_accounts WHERE merchant_id = shop AND id = account FOR NO KEY UPDATE;
$$;

-- Serialize writes that can affect membership, COD or the canonical delivery event with the
-- finalizer. Late source facts still commit. Consumers require actual frozen membership.
CREATE FUNCTION lock_settlement_shipment_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  account RECORD;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM lock_settlement_cohort_account(NEW.merchant_id, NEW.carrier_account_id);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM lock_settlement_cohort_account(OLD.merchant_id, OLD.carrier_account_id);
  ELSE
    FOR account IN
      SELECT DISTINCT merchant_id, carrier_account_id
      FROM (VALUES (OLD.merchant_id, OLD.carrier_account_id), (NEW.merchant_id, NEW.carrier_account_id))
        AS owners(merchant_id, carrier_account_id)
      ORDER BY merchant_id, carrier_account_id
    LOOP
      PERFORM lock_settlement_cohort_account(account.merchant_id, account.carrier_account_id);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER settlement_cohort_shipment_write
  AFTER INSERT OR DELETE OR UPDATE OF merchant_id, carrier_account_id, current_status, delivered_at, cod_amount
  ON shipments FOR EACH ROW EXECUTE FUNCTION lock_settlement_shipment_account();

CREATE FUNCTION lock_settlement_delivery_events() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  account RECORD;
BEGIN
  FOR account IN
    SELECT DISTINCT s.merchant_id, s.carrier_account_id FROM cohort_events e
      JOIN shipments s ON s.id = e.shipment_id
      ORDER BY s.merchant_id, s.carrier_account_id
  LOOP
    PERFORM lock_settlement_cohort_account(account.merchant_id, account.carrier_account_id);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER settlement_cohort_event_insert AFTER INSERT ON shipment_events
  REFERENCING NEW TABLE AS cohort_events FOR EACH STATEMENT EXECUTE FUNCTION lock_settlement_delivery_events();
CREATE TRIGGER settlement_cohort_event_delete AFTER DELETE ON shipment_events
  REFERENCING OLD TABLE AS cohort_events FOR EACH STATEMENT EXECUTE FUNCTION lock_settlement_delivery_events();
CREATE TRIGGER settlement_cohort_event_update_before AFTER UPDATE ON shipment_events
  REFERENCING OLD TABLE AS cohort_events FOR EACH STATEMENT EXECUTE FUNCTION lock_settlement_delivery_events();
CREATE TRIGGER settlement_cohort_event_update_after AFTER UPDATE ON shipment_events
  REFERENCING NEW TABLE AS cohort_events FOR EACH STATEMENT EXECUTE FUNCTION lock_settlement_delivery_events();

-- Polling writes canonical shipment_events without updating shipments.delivered_at.
CREATE FUNCTION missing_statement_delivery_time(shipment UUID, recorded TIMESTAMPTZ)
RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS $$
  SELECT COALESCE(recorded, (
    SELECT CASE WHEN normalized_status = 'DELIVERED' THEN occurred_at END
    FROM shipment_events WHERE shipment_id = shipment
    ORDER BY occurred_at DESC, received_at DESC, id DESC LIMIT 1
  ));
$$;

CREATE FUNCTION protect_settlement_cutoff_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD; -- Account/tenant deletion uses the existing cascading lifecycle.
  END IF;
  RAISE EXCEPTION 'locked settlement evidence is immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER settlement_cutoff_immutable BEFORE UPDATE OR DELETE ON settlement_cutoffs
  FOR EACH ROW EXECUTE FUNCTION protect_settlement_cutoff_evidence();
CREATE TRIGGER settlement_cutoff_member_immutable BEFORE UPDATE OR DELETE ON settlement_cutoff_members
  FOR EACH ROW EXECUTE FUNCTION protect_settlement_cutoff_evidence();
CREATE TRIGGER settlement_opening_approved_immutable BEFORE UPDATE OR DELETE ON settlement_opening_carries
  FOR EACH ROW WHEN (OLD.approved_by IS NOT NULL) EXECUTE FUNCTION protect_settlement_cutoff_evidence();

CREATE FUNCTION protect_settlement_member_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_settlement_cohort_account(NEW.merchant_id, NEW.carrier_account_id);
  IF EXISTS (SELECT 1 FROM settlement_cutoffs b WHERE b.merchant_id = NEW.merchant_id
    AND b.carrier_account_id = NEW.carrier_account_id AND b.cutoff = NEW.cutoff) THEN
    RAISE EXCEPTION 'locked settlement membership is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER settlement_cutoff_member_before_lock BEFORE INSERT ON settlement_cutoff_members
  FOR EACH ROW EXECUTE FUNCTION protect_settlement_member_insert();

-- The existing missing-statement history accepts the new cutoff evidence gap.
ALTER TABLE missing_statement_evaluations
  DROP CONSTRAINT missing_statement_evaluations_shape_check,
  ADD CONSTRAINT missing_statement_evaluations_shape_check CHECK (
    sequence >= 1
    AND outcome IN ('NOT_ELIGIBLE', 'ELIGIBLE_WAITING_BATCH', 'BATCH_CLOSED_WAITING_TRANSFER',
      'OVERDUE_MISSING_COD_SUSPECTED', 'VALID_EXCLUSION', 'DATA_INCOMPLETE',
      'STATEMENT_RECEIVED', 'SHIPMENT_NOT_DELIVERED')
    AND (reason_code IS NULL OR reason_code IN ('NO_DELIVERY_TIME', 'NO_SETTLEMENT_POLICY',
      'INVALID_SETTLEMENT_POLICY', 'NO_BATCH_CLOSE', 'NO_LOCKED_REMITTANCE'))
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
