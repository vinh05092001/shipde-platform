-- Per-role PostgreSQL timeouts (timeout-budget.md). Run as a superuser with psql -v ON_ERROR_STOP=1.
-- Role names are examples: use the roles your DATABASE_URL values connect as. Settings apply to new
-- sessions; restart the API and worker (or PgBouncer) afterwards.
--
-- The API also sends statement_timeout / idle_in_transaction_session_timeout at connection start
-- (DB_STATEMENT_TIMEOUT_MS / DB_IDLE_IN_TRANSACTION_TIMEOUT_MS). Behind PgBouncer set those to 0 and
-- rely on these role settings, because PgBouncer refuses the `options` startup parameter.

-- Request path: short statements, short lock waits.
ALTER ROLE shipde_api SET statement_timeout = '30s';
ALTER ROLE shipde_api SET lock_timeout = '5s';
ALTER ROLE shipde_api SET idle_in_transaction_session_timeout = '60s';

-- Worker: exports, imports, reconciliation. Longer, but still bounded.
ALTER ROLE shipde_worker SET statement_timeout = '5min';
ALTER ROLE shipde_worker SET lock_timeout = '15s';
ALTER ROLE shipde_worker SET idle_in_transaction_session_timeout = '5min';

-- Migrations (prisma migrate deploy): no statement cap, but never wait forever on a lock held by
-- live traffic. Run migrations as this role only.
ALTER ROLE shipde_migrate SET statement_timeout = 0;
ALTER ROLE shipde_migrate SET lock_timeout = '10s';
ALTER ROLE shipde_migrate SET idle_in_transaction_session_timeout = '10min';

-- Read-only reporting / support access.
ALTER ROLE shipde_readonly SET statement_timeout = '15s';
ALTER ROLE shipde_readonly SET default_transaction_read_only = on;
ALTER ROLE shipde_readonly SET idle_in_transaction_session_timeout = '30s';

-- Server-wide safety net for any other session (postgresql.conf or ALTER SYSTEM):
--   idle_session_timeout = 0             (PgBouncer and Prisma pools keep idle sessions on purpose)
--   tcp_keepalives_idle = 60, tcp_keepalives_interval = 10, tcp_keepalives_count = 6
--   listen_addresses = 'localhost'      (never the public interface)

-- Verify:
--   SELECT rolname, rolconfig FROM pg_roles WHERE rolname LIKE 'shipde_%';
--   SHOW statement_timeout;   -- from a session of each role
