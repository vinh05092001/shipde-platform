import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ShipmentStatusEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { COD_OUTCOMES, codCheckView, codResult } from './cod-check-rules';

const MIGRATION = join(
  __dirname,
  '../../../../prisma/migrations/20261203162000_feat_aud_02_cod_findings/migration.sql'
);

/** The quoted values of the `IN (...)` list that follows `"<column>" IN`. */
function checkList(sql: string, column: string): string[] {
  const m = new RegExp(`"${column}" IN \\(([^)]*)\\)`).exec(sql);
  assert.ok(m, `no IN list for ${column}`);
  return [...m[1].matchAll(/'([A-Z_]+)'/g)].map((v) => v[1]).sort();
}

test('AC-AUD-02-02 the stored CHECK lists match every outcome and status the code writes', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  assert.deepEqual(checkList(sql, 'outcome'), [...COD_OUTCOMES].sort());
  assert.deepEqual(checkList(sql, 'shipment_status'), Object.values(ShipmentStatusEnum).sort());
  // Every status reaches a written outcome inside the list (not-final ones as UNVERIFIABLE).
  for (const status of Object.values(ShipmentStatusEnum)) {
    const r = codResult(0n, { id: 'x', current_status: status, cod_amount: 0n });
    assert.ok(COD_OUTCOMES.includes(r.outcome), status);
  }
});

test('AC-AUD-02-04 an import with no stored result fails closed instead of crashing', () => {
  assert.throws(
    () => codCheckView({ id: 'i', carrier_account_id: 'a' }, []),
    (e: CanonicalApiException) => e.getStatus() === 500 && !e.retryable
  );
});
