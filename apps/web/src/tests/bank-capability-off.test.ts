import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  BankAllocationError,
  fetchBankAllocations,
} from '@/features/bank-allocations/bank-allocations-api';
import { listBankMatchSuggestions } from '@/features/bank-match-suggestions/bank-match-suggestions-api';
import { runBankExactMatch } from '@/features/bank-reference-matches/bank-reference-matches-api';
import { uploadBankStatementImport } from '@/features/bank-statements/bank-statements-api';
import { capabilityOffMessage } from '@/features/shop-entitlements/capability-off';

/**
 * FEAT-ADM-06 (UI QA 10/12 N1): a 403 CAPABILITY_DISABLED from the COD bank reconciliation API is
 * the platform switching the capability off, not a missing role permission.
 */
const ID = '11111111-1111-4111-8111-111111111111';
const realFetch = globalThis.fetch;
const g = globalThis as unknown as { window?: unknown; localStorage?: unknown };

function reply(code: string, extra: Record<string, unknown> = {}) {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error: { code, message: 'x', retryable: false, ...extra },
        meta: { correlation_id: 'corr-403' },
      }),
      { status: 403, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;
}
const OFF = () => reply('CAPABILITY_DISABLED', { capability: 'COD_BANK_RECONCILIATION' });
const ROLE = () => reply('FORBIDDEN');

afterEach(() => {
  globalThis.fetch = realFetch;
  delete g.window;
  delete g.localStorage;
});

describe('COD bank reconciliation: CAPABILITY_DISABLED is its own state', () => {
  it('bank statements upload', async () => {
    const input = { file_name: 'a.csv', content_base64: 'YQ==' };
    OFF();
    const off = await uploadBankStatementImport('t', input);
    assert.ok(!off.ok && off.kind === 'capability_off');
    assert.equal(off.capability, 'COD_BANK_RECONCILIATION');
    ROLE();
    const role = await uploadBankStatementImport('t', input);
    assert.ok(!role.ok && role.kind === 'forbidden');
  });

  it('bank match suggestions', async () => {
    OFF();
    const off = await listBankMatchSuggestions('t', ID);
    assert.ok(!off.ok && off.kind === 'capability_off');
    assert.equal(off.capability, 'COD_BANK_RECONCILIATION');
    ROLE();
    const role = await listBankMatchSuggestions('t', ID);
    assert.ok(!role.ok && role.kind === 'forbidden');
  });

  it('bank reference matches', async () => {
    OFF();
    const off = await runBankExactMatch('t', ID);
    assert.ok(!off.ok && off.kind === 'capability_off');
    assert.equal(off.capability, 'COD_BANK_RECONCILIATION');
    ROLE();
    const role = await runBankExactMatch('t', ID);
    assert.ok(!role.ok && role.kind === 'forbidden');
  });

  it('bank allocations', async () => {
    g.window = {};
    g.localStorage = { getItem: () => 'token' };
    const selector = { mode: 'line' as const, bankLineId: ID };
    OFF();
    const off = await fetchBankAllocations(selector).catch((e: unknown) => e);
    assert.ok(off instanceof BankAllocationError);
    assert.equal(off.kind, 'capability-off');
    assert.equal(off.capability, 'COD_BANK_RECONCILIATION');
    assert.equal(off.message, capabilityOffMessage('COD_BANK_RECONCILIATION'));
    assert.match(off.message, /Ship Dễ đã tắt tính năng “Đối soát ngân hàng COD”/);
    ROLE();
    const role = await fetchBankAllocations(selector).catch((e: unknown) => e);
    assert.ok(role instanceof BankAllocationError);
    assert.equal(role.kind, 'forbidden');
    assert.equal(role.capability, null);
  });

  it('a CAPABILITY_DISABLED body without a known capability still reads as switched off', async () => {
    reply('CAPABILITY_DISABLED', { capability: 'NOPE' });
    const off = await runBankExactMatch('t', ID);
    assert.ok(!off.ok && off.kind === 'capability_off');
    assert.equal(off.capability, 'UNKNOWN');
    assert.match(capabilityOffMessage(off.capability), /Ship Dễ đã tắt tính năng này/);
  });
});
