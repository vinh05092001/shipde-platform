BEGIN;
GRANT CONNECT ON DATABASE shipde TO shipde_api, shipde_worker;
GRANT USAGE ON SCHEMA public TO shipde_api, shipde_worker;
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.%I TO shipde_api, shipde_worker',
              schemaname, tablename)
FROM pg_tables
WHERE schemaname = 'public' AND tableowner = 'shipde_migrate' AND tablename <> '_prisma_migrations'
\gexec
SELECT format('GRANT SELECT ON %I.%I TO shipde_api, shipde_worker', schemaname, viewname)
FROM pg_views WHERE schemaname = 'public' AND viewowner = 'shipde_migrate'
\gexec
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shipde_api, shipde_worker;
COMMIT;
