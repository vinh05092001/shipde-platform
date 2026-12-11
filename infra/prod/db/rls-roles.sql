-- DBA only. Run after migrations in the app database with its schema as current_schema().
-- Required session parameter: shipde.money_rollout_mode = off | audit | enforce.
-- One atomic statement; does not set passwords, enable LOGIN, add global BYPASSRLS, or change owners.
DO $rollout$
DECLARE
  rollout_mode text := current_setting('shipde.money_rollout_mode', true);
  app_schema text := current_schema();
  principal text;
  relation_name text;
  predicate text;
BEGIN
  IF rollout_mode IS NULL OR rollout_mode NOT IN ('off', 'audit', 'enforce') THEN
    RAISE EXCEPTION 'Explicit shipde.money_rollout_mode required';
  END IF;
  PERFORM set_config('lock_timeout', '5s', true);
  -- Deliberately refuse partial or expanded schemas until this first slice is updated.
  IF (SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = app_schema AND p.polname = 'money_tenant') <> 21 THEN
    RAISE EXCEPTION 'Expected 21 staged money policies in schema %', app_schema;
  END IF;

  IF rollout_mode <> 'off' THEN
    FOREACH principal IN ARRAY ARRAY[
      'shipde_money_api', 'shipde_money_operator', 'shipde_money_worker',
      'shipde_money_bypass', 'shipde_money_audit'
    ] LOOP
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = principal) THEN
        EXECUTE format('CREATE ROLE %I NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION',
          principal);
      END IF;
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = principal AND
        (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR
          (rolcanlogin AND principal IN ('shipde_money_bypass', 'shipde_money_audit')))) THEN
        RAISE EXCEPTION 'Unexpected attributes on role %', principal;
      END IF;
    END LOOP;
    GRANT shipde_money_bypass TO shipde_money_operator, shipde_money_worker;
    REVOKE shipde_money_bypass FROM shipde_money_api;
    IF rollout_mode = 'audit' THEN
      GRANT shipde_money_audit TO shipde_money_api;
      EXECUTE format('GRANT EXECUTE ON FUNCTION %I.money_rls_audit_allow(boolean) TO shipde_money_audit', app_schema);
    ELSE
      REVOKE shipde_money_audit FROM shipde_money_api;
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %I.money_rls_audit_allow(boolean) FROM shipde_money_audit', app_schema);
    END IF;

    IF pg_has_role('shipde_money_api', 'shipde_money_bypass', 'MEMBER') OR
       (rollout_mode = 'enforce' AND pg_has_role('shipde_money_api', 'shipde_money_audit', 'MEMBER')) THEN
      RAISE EXCEPTION 'Unexpected inherited membership on shipde_money_api';
    END IF;
    IF NOT (has_database_privilege('shipde_money_api', current_database(), 'CONNECT')
        AND has_database_privilege('shipde_money_operator', current_database(), 'CONNECT')
        AND has_database_privilege('shipde_money_worker', current_database(), 'CONNECT')) THEN
      EXECUTE format('GRANT CONNECT ON DATABASE %I TO shipde_money_api, shipde_money_operator, shipde_money_worker',
        current_database());
    END IF;
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO shipde_money_api, shipde_money_operator, shipde_money_worker',
      app_schema);
    -- Match runtime access needs, not DDL/admin privileges; Prisma history stays owner-only.
    FOR relation_name IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = app_schema AND c.relkind IN ('r', 'p') AND c.relname <> '_prisma_migrations'
    LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO shipde_money_api, shipde_money_operator, shipde_money_worker',
        app_schema, relation_name);
    END LOOP;
    EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO shipde_money_api, shipde_money_operator, shipde_money_worker',
      app_schema);
  END IF;

  FOR relation_name, predicate IN
    SELECT c.relname, pg_get_expr(p.polqual, c.oid)
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = app_schema AND p.polname = 'money_tenant'
    ORDER BY c.relname
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS money_audit ON %I.%I', app_schema, relation_name);
    IF rollout_mode = 'off' THEN
      EXECUTE format('ALTER TABLE %I.%I NO FORCE ROW LEVEL SECURITY', app_schema, relation_name);
      EXECUTE format('ALTER TABLE %I.%I DISABLE ROW LEVEL SECURITY', app_schema, relation_name);
      CONTINUE;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS money_operator ON %I.%I', app_schema, relation_name);
    EXECUTE format('CREATE POLICY money_operator ON %I.%I FOR ALL TO shipde_money_bypass USING (true) WITH CHECK (true)',
      app_schema, relation_name);
    IF rollout_mode = 'audit' THEN
      EXECUTE format('CREATE POLICY money_audit ON %I.%I FOR ALL TO shipde_money_audit USING (%I.money_rls_audit_allow(%s)) WITH CHECK (%I.money_rls_audit_allow(%s))',
        app_schema, relation_name, app_schema, predicate, app_schema, predicate);
    END IF;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', app_schema, relation_name);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', app_schema, relation_name);
  END LOOP;
END;
$rollout$;
