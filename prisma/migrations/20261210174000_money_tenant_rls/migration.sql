-- First money slice. Group membership is provisioned by the DBA, not this migration.
-- It is NOT PostgreSQL BYPASSRLS; its allow policy is restricted to these tables.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shipde_money_bypass') THEN
    CREATE ROLE shipde_money_bypass NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles
    WHERE rolname = 'shipde_money_bypass'
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)) THEN
    RAISE EXCEPTION 'shipde_money_bypass must be an unprivileged NOLOGIN group';
  END IF;
END $$;

DO $$
DECLARE
  relation_name text;
  schema_name text := current_schema();
  merchant_check text := 'merchant_id = NULLIF(pg_catalog.current_setting(''app.current_merchant_id'', true), '''')::uuid';
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'bank_statement_imports', 'bank_statement_import_lines',
    'bank_statement_promotions', 'bank_transactions', 'bank_allocations',
    'bank_allocation_reversals', 'audit_periods', 'audit_period_transitions',
    'settlement_batches', 'settlement_lines', 'settlement_cutoffs', 'settlement_cutoff_members',
    'waybill_match_results', 'carrier_statement_line_matches', 'billable_events',
    'carrier_statements', 'carrier_statement_imports', 'carrier_statement_import_lines',
    'carrier_statement_promotions', 'cod_findings', 'statement_rows'
  ] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', schema_name, relation_name);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', schema_name, relation_name);
    IF relation_name = 'statement_rows' THEN
      -- Legacy statement rows have no merchant_id. Authorize the immutable parent tenant.
      merchant_check := format(
        'EXISTS (SELECT 1 FROM %I.carrier_statements parent WHERE parent.id = statement_rows.statement_id AND parent.merchant_id = NULLIF(pg_catalog.current_setting(''app.current_merchant_id'', true), '''')::uuid)',
        schema_name
      );
    END IF;
    EXECUTE format(
      'CREATE POLICY money_tenant ON %I.%I FOR ALL TO PUBLIC USING (%s) WITH CHECK (%s)',
      schema_name, relation_name, merchant_check, merchant_check
    );
    EXECUTE format(
      'CREATE POLICY money_operator ON %I.%I FOR ALL TO shipde_money_bypass USING (true) WITH CHECK (true)',
      schema_name, relation_name
    );
  END LOOP;
END $$;
