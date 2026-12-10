import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { serverLimits, withPostgresSessionTimeouts } from '@shipde/config';
import { getTenantId, isMoneyOperator } from './tenant-context';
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
  return optionsForDatabase(env.DATABASE_URL, env);
}

function optionsForDatabase(url: string | undefined, env: NodeJS.ProcessEnv) {
  if (!url) return undefined;
  const limits = serverLimits(env, []);
  const timed = withPostgresSessionTimeouts(url, {
    statementTimeoutMs: limits.DB_STATEMENT_TIMEOUT_MS,
    idleInTransactionTimeoutMs: limits.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
  return { datasources: { db: { url: timed } } };
}

function dbOperation(target: PrismaClient | ExtendedPrismaClient, key: string): unknown {
  const value = Reflect.get(target, key);
  return typeof value === 'function' ? value.bind(target) : value;
}

function createExtendedClient(client: PrismaClient) {
  return client.$extends(tenantRlsExtension(client));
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
  operator: boolean
): Promise<'up' | 'down'> {
  const [row] = await db.$queryRaw<{ allowed: boolean }[]>`
    SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND
      CASE WHEN ${operator}::boolean THEN pg_has_role(current_user, bypass.oid, 'USAGE')
      ELSE NOT pg_has_role(current_user, bypass.oid, 'MEMBER') AND (
        SELECT count(*) = ${protectedMoneyTables.length}::integer
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname IN (${Prisma.join(protectedMoneyTables)})
          AND c.relrowsecurity AND c.relforcerowsecurity
          AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
          AND EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'money_tenant')
      ) END AS allowed
    FROM pg_roles r CROSS JOIN pg_roles bypass
    WHERE r.rolname = current_user AND bypass.rolname = 'shipde_money_bypass'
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

  constructor(@Optional() options?: ConstructorParameters<typeof PrismaClient>[0]) {
    super(options ?? defaultPrismaOptions());
    const scoped = createExtendedClient(this);
    this.extended = scoped;

    const operatorOptions = optionsForDatabase(
      process.env.MONEY_RLS_OPERATOR_DATABASE_URL,
      process.env
    );
    this.moneyOperator = operatorOptions ? new PrismaClient(operatorOptions) : undefined;

    return new Proxy(this, {
      get: (base, key) => {
        if (typeof key !== 'string' || (!dbOperations.has(key) && key !== 'extended')) {
          return Reflect.get(base, key);
        }
        if (isMoneyOperator()) {
          if (getTenantId()) {
            throw new Error('Cannot use a money operator connection inside a tenant context');
          }
          if (!base.moneyOperator && process.env.NODE_ENV === 'production') {
            throw new ServiceUnavailableException('Dịch vụ tài chính tạm thời gián đoạn.');
          }
          // With no configured operator only local/test can use the ordinary connection;
          // the database policy still grants nothing to an unprivileged role.
          const target = base.moneyOperator ?? base;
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

  /** Bounded readiness; production requires distinct least-privilege pools. */
  async checkReadiness(timeoutMs = 2000): Promise<'up' | 'down'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Database check timed out')), timeoutMs);
      });
      if (process.env.NODE_ENV !== 'production') {
        await Promise.race([this.$queryRaw`SELECT 1`, timeout]);
        return 'up';
      }
      if (!this.moneyOperator) return 'down';
      const [api, operator] = await Promise.race([
        Promise.all([
          moneyConnectionRoleReady(this, false),
          moneyConnectionRoleReady(this.moneyOperator, true),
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
