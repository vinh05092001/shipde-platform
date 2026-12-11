/**
 * Portions of this file are derived from prisma/prisma-client-extensions:
 * https://github.com/prisma/prisma-client-extensions/tree/main/row-level-security
 *
 * Copyright 2023 Prisma Data, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  getTenantId,
  MONEY_TENANT_SETTING,
  TENANT_SETTING,
  type MoneyRlsMode,
} from './tenant-context';

function bindTenant(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  tenantId: string,
  mode: MoneyRlsMode
) {
  if (mode === 'off') {
    return tx.$executeRaw`SELECT set_config(${TENANT_SETTING}, ${tenantId}, true)`;
  }
  return tx.$executeRaw`SELECT set_config(${TENANT_SETTING}, ${tenantId}, true),
                            set_config(${MONEY_TENANT_SETTING}, ${tenantId}, true)`;
}

/**
 * All tenant queries, including raw SQL and nested relations, share the same PostgreSQL
 * transaction as the two local settings. Callback transactions get the native tx client;
 * array transactions keep original PrismaPromises and their options on the same connection.
 */
export function tenantRlsExtension(base: PrismaClient, mode: MoneyRlsMode = 'off') {
  const baseTransaction = base.$transaction.bind(base) as (...args: unknown[]) => Promise<unknown>;
  const configured = new AsyncLocalStorage<true>();

  async function scopedOperation({
    args,
    query,
  }: {
    args: unknown;
    query: (args: unknown) => Promise<unknown>;
  }) {
    const tenantId = getTenantId();
    if (!tenantId || configured.getStore()) return query(args);
    const [, result] = (await baseTransaction([bindTenant(base, tenantId, mode), query(args)])) as [
      unknown,
      unknown,
    ];
    return result;
  }

  return Prisma.defineExtension({
    name: 'tenant-rls',
    client: {
      async $transaction(...args: unknown[]): Promise<unknown> {
        const tenantId = getTenantId();
        if (!tenantId) return baseTransaction(...args);
        const [first, options] = args;
        if (Array.isArray(first)) {
          if (mode === 'off') return baseTransaction(...args);
          return configured.run(true, async () => {
            const [, ...results] = (await baseTransaction(
              [bindTenant(base, tenantId, mode), ...first],
              options
            )) as unknown[];
            return results;
          });
        }
        return baseTransaction(async (tx: Prisma.TransactionClient) => {
          await bindTenant(tx, tenantId, mode);
          return (first as (txClient: Prisma.TransactionClient) => Promise<unknown>)(tx);
        }, options);
      },
    },
    query: {
      order: {
        $allOperations(operation) {
          if (mode !== 'off') return operation.query(operation.args);
          return scopedOperation(operation);
        },
      },
      $allOperations(operation) {
        if (mode === 'off') return operation.query(operation.args);
        return scopedOperation(operation);
      },
    },
  });
}
