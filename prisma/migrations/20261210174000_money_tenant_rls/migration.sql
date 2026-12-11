-- Stage the tenant predicate only. The existing login and data path are unchanged until
-- infra/prod/db/rls-roles.sql explicitly enables RLS. No CREATEROLE privilege is required.
CREATE FUNCTION money_rls_audit_allow(allowed boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog
AS $function$
BEGIN
  IF allowed IS NOT TRUE
    AND current_setting('shipde.money_audit_logged', true) IS DISTINCT FROM '1' THEN
    PERFORM set_config('shipde.money_audit_logged', '1', true);
    RAISE LOG 'shipde_money_rls_would_deny';
  END IF;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION money_rls_audit_allow(boolean) FROM PUBLIC;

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
  END LOOP;
END $$;
