// Exact hosts and database names used by the local development/test setup.
// No network/DNS lookup or user-defined host allowlist belongs in this safety check.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const LOCAL_DATABASES = new Set(['/shipde_dev', '/shipde_test']);
// Only known Prisma connection options; in particular, no Unix socket/host/hostaddr override.
const PARAMETERS = new Set([
  'schema',
  'connection_limit',
  'connect_timeout',
  'pool_timeout',
  'socket_timeout',
  'sslmode',
  'pgbouncer',
]);

export class DemoSeedRefusal extends Error {}

export function requireDemoSeedTarget(env: NodeJS.ProcessEnv): string {
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') {
    throw new DemoSeedRefusal(
      'Từ chối seed mẫu: chỉ dùng NODE_ENV=development hoặc test. / Demo seed requires development or test mode.'
    );
  }
  if (env.SHIPDE_ALLOW_DEMO_SEED !== '1') {
    throw new DemoSeedRefusal(
      'Từ chối seed mẫu: cần SHIPDE_ALLOW_DEMO_SEED=1. / Demo seed requires explicit opt-in.'
    );
  }
  const databaseUrl = env.DATABASE_URL ?? '';
  const hasRawWhitespaceOrBackslash = /[\s\\]/.test(databaseUrl);
  const url =
    !hasRawWhitespaceOrBackslash && URL.canParse(databaseUrl) ? new URL(databaseUrl) : undefined;
  if (
    !url ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !LOCAL_HOSTS.has(url.hostname.toLowerCase()) ||
    !LOCAL_DATABASES.has(url.pathname) ||
    url.hash ||
    [...url.searchParams.keys()].some((key) => !PARAMETERS.has(key))
  ) {
    throw new DemoSeedRefusal(
      'Từ chối seed mẫu: chỉ cho phép PostgreSQL loopback với DB shipde_dev hoặc shipde_test, không ghi đè đích kết nối. / Use a loopback development database, without endpoint overrides.'
    );
  }
  return databaseUrl;
}
