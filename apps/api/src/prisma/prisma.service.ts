import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { serverLimits, withPostgresSessionTimeouts } from '@shipde/config';
import { getTenantId, isMoneyOperator, moneyRlsMode, type MoneyRlsMode } from './tenant-context';
import { tenantRlsExtension } from './tenant-rls.extension';

/**
 * Default client options: the configured DATABASE_URL with the API's statement and
 * idle-in-transaction timeouts (TASK-FOUND-03 hardening). validateConfig already rejected invalid
 * values at startup, so the defaults stand in for them here. Long transactions keep their Prisma
 * `timeout`; the server cap is per statement, and `SET LOCAL statement_timeout` raises it for one
 * transaction when a single statement legitimately needs longer.
 */
export function defaultPrismaOptions(
  env: NodeJS.ProcessEnv = process.env
): ConstructorParameters<typeof PrismaClient>[0] {
  const url = env.DATABASE_URL;
  if (!url) return undefined;
  const timed = timedDatabaseUrl(url, env);
  return timed === url ? undefined : { datasources: { db: { url: timed } } };
}

function timedDatabaseUrl(url: string, env: NodeJS.ProcessEnv) {
  const limits = serverLimits(env, []);
  return withPostgresSessionTimeouts(url, {
    statementTimeoutMs: limits.DB_STATEMENT_TIMEOUT_MS,
    idleInTransactionTimeoutMs: limits.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
}

function dbOperation(target: PrismaClient | ExtendedPrismaClient, key: string): unknown {
  const value = Reflect.get(target, key);
  return typeof value === 'function' ? value.bind(target) : value;
}

function createExtendedClient(client: PrismaClient, mode: MoneyRlsMode) {
  return client.$extends(tenantRlsExtension(client, mode));
}

export type ExtendedPrismaClient = ReturnType<typeof createExtendedClient>;

// Must match the first money RLS migration. A pre-created role alone cannot make API ready.
const protectedMoneyTables = [
  'bank_statement_imports',
  'bank_statement_import_lines',
  'bank_statement_promotions',
  'bank_transactions',
  'bank_allocations',
  'bank_allocation_reversals',
  'audit_periods',
  'audit_period_transitions',
  'settlement_batches',
  'settlement_lines',
  'settlement_cutoffs',
  'settlement_cutoff_members',
  'waybill_match_results',
  'carrier_statement_line_matches',
  'billable_events',
  'carrier_statements',
  'carrier_statement_imports',
  'carrier_statement_import_lines',
  'carrier_statement_promotions',
  'cod_findings',
  'statement_rows',
];

// Verify identity/capabilities, never connection strings. Membership checks deny an API
// login that could SET ROLE even if it does not inherit the policy role directly.
export async function moneyConnectionRoleReady(
  db: PrismaClient,
  operator: boolean,
  mode: Exclude<MoneyRlsMode, 'off'> = 'enforce'
): Promise<'up' | 'down'> {
  const [row] = await db.$queryRaw<{ allowed: boolean }[]>`
    SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb
      AND NOT r.rolreplication AND
      CASE WHEN ${operator}::boolean THEN pg_has_role(current_user, bypass.oid, 'USAGE')
        AND NOT pg_has_role(current_user, audit.oid, 'MEMBER')
      ELSE NOT pg_has_role(current_user, bypass.oid, 'MEMBER')
        AND CASE WHEN ${mode} = 'audit' THEN pg_has_role(current_user, audit.oid, 'USAGE')
                 ELSE NOT pg_has_role(current_user, audit.oid, 'MEMBER') END
        AND (
        SELECT count(*) = ${protectedMoneyTables.length}::integer
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname IN (${Prisma.join(protectedMoneyTables)})
          AND c.relrowsecurity AND c.relforcerowsecurity
          AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
          AND EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'money_tenant')
          AND EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid
                      AND p.polname = 'money_operator' AND p.polroles = ARRAY[bypass.oid])
          AND CASE WHEN ${mode} = 'audit' THEN EXISTS (
            SELECT FROM pg_policy p WHERE p.polrelid = c.oid
              AND p.polname = 'money_audit' AND p.polroles = ARRAY[audit.oid]
          ) ELSE NOT EXISTS (
            SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'money_audit'
          ) END
          AND NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid
                          AND p.polname NOT IN ('money_tenant', 'money_operator', 'money_audit'))
      ) END AS allowed
    FROM pg_roles r CROSS JOIN pg_roles bypass CROSS JOIN pg_roles audit
    WHERE r.rolname = current_user AND bypass.rolname = 'shipde_money_bypass'
      AND audit.rolname = 'shipde_money_audit'
  `;
  return row?.allowed ? 'up' : 'down';
}

// Route both direct queries and callback/array transactions through the same scoped client.
const dbOperations = new Set([
  ...Object.keys(Prisma.ModelName).map((model) => model[0].toLowerCase() + model.slice(1)),
  '$transaction',
  '$queryRaw',
  '$queryRawUnsafe',
  '$executeRaw',
  '$executeRawUnsafe',
]);

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  readonly extended: ExtendedPrismaClient;
  private readonly moneyOperator?: PrismaClient;
  private readonly mode: MoneyRlsMode;

  constructor(@Optional() options?: ConstructorParameters<typeof PrismaClient>[0]) {
    super(options ?? defaultPrismaOptions());
    this.mode = moneyRlsMode();
    const scoped = createExtendedClient(this, this.mode);
    this.extended = scoped;
    if (this.mode === 'off') return;

    const operatorUrl = process.env.MONEY_RLS_OPERATOR_DATABASE_URL;
    if (operatorUrl) {
      this.moneyOperator = new PrismaClient({
        datasources: { db: { url: timedDatabaseUrl(operatorUrl, process.env) } },
      });
    }

    return new Proxy(this, {
      get: (base, key) => {
        if (typeof key !== 'string' || (!dbOperations.has(key) && key !== 'extended')) {
          return Reflect.get(base, key);
        }
        if (isMoneyOperator()) {
          if (getTenantId()) {
            throw new Error('Cannot use a money operator connection inside a tenant context');
          }
          if (!base.moneyOperator) {
            throw new ServiceUnavailableException('Dịch vụ tài chính tạm thời gián đoạn.');
          }
          const target = base.moneyOperator;
          return key === 'extended' ? target : dbOperation(target, key);
        }
        return getTenantId() && dbOperations.has(key)
          ? dbOperation(scoped, key)
          : dbOperation(base, key);
      },
    });
  }

  async onModuleInit(): Promise<void> {
    // Non-blocking initial connection: do not await $connect() during module bootstrap.
    // A slow, unreachable, or blackholed database must never block Nest bootstrap
    // or prevent the HTTP server from immediately serving /health/live.
    void this.$connect().catch(() => {
      // Detached connect failure is handled gracefully; readiness probe will report down.
    });
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([this.$disconnect(), this.moneyOperator?.$disconnect()]);
  }

  /** Off preserves the legacy readiness probe. Active modes require both configured roles. */
  async checkReadiness(timeoutMs = 2000): Promise<'up' | 'down'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Database check timed out')), timeoutMs);
      });
      if (this.mode === 'off') {
        await Promise.race([this.$queryRaw`SELECT 1`, timeout]);
        return 'up';
      }
      if (!this.moneyOperator) return 'down';
      const [api, operator] = await Promise.race([
        Promise.all([
          moneyConnectionRoleReady(this, false, this.mode),
          moneyConnectionRoleReady(this.moneyOperator, true, this.mode),
        ]),
        timeout,
      ]);
      return api === 'up' && operator === 'up' ? 'up' : 'down';
    } catch {
      return 'down';
    } finally {
      clearTimeout(timer);
    }
  }
}
