import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createReopenCommand,
  parseReopenResponse,
  REOPEN_REASON_MAX,
  reopenReasonProblem,
} from '../features/support/support-reopen-api';

const TICKET_ID = 'c0000000-0000-0000-0000-00000000000a';
const REPLY_ID = 'd0000000-0000-0000-0000-000000000009';

describe('reopenReasonProblem & createReopenCommand', () => {
  it('accepts non-blank NFC reason within 1..5000 Unicode code points', () => {
    assert.equal(reopenReasonProblem('Vấn đề tái diễn khi in nhãn GHN.'), null);
    const cmd = createReopenCommand(3, 'Vấn đề tái diễn.');
    assert.ok(cmd !== null);
    assert.equal(cmd.version, 3);
    assert.equal(cmd.reason, 'Vấn đề tái diễn.');
    assert.match(cmd.requestId, /^web-reopen-[0-9a-f]{16}$/);
  });

  it('rejects blank, >5000 code-point reasons, or invalid ticket version', () => {
    assert.ok(reopenReasonProblem('   \n\t ') !== null);
    assert.ok(reopenReasonProblem('a'.repeat(REOPEN_REASON_MAX + 1)) !== null);
    assert.equal(createReopenCommand(0, 'Valid reason'), null);
    assert.equal(createReopenCommand(2, '   '), null);
  });
});

describe('parseReopenResponse', () => {
  it('decodes a valid 200 SupportStatusChanged payload incrementing version by 1', () => {
    const parsed = parseReopenResponse(
      {
        data: {
          id: TICKET_ID.toUpperCase(),
          status: 'OPEN',
          version: 4,
          resolved_at: null,
          reply_id: REPLY_ID,
        },
      },
      TICKET_ID,
      3,
      'corr-reopen-1'
    );
    assert.ok(parsed !== null);
    assert.equal(parsed.status, 'OPEN');
    assert.equal(parsed.version, 4);
    assert.equal(parsed.resolved_at, null);
    assert.equal(parsed.reply_id, REPLY_ID);
    assert.equal(parsed.correlationId, 'corr-reopen-1');
  });

  it('rejects mismatched ticket id, wrong version increment, non-OPEN status, non-null resolved_at, or bad reply_id', () => {
    const base = {
      id: TICKET_ID,
      status: 'OPEN',
      version: 4,
      resolved_at: null,
      reply_id: REPLY_ID,
    };
    assert.equal(parseReopenResponse({ data: { ...base, version: 3 } }, TICKET_ID, 3, 'c'), null);
    assert.equal(
      parseReopenResponse({ data: { ...base, status: 'RESOLVED' } }, TICKET_ID, 3, 'c'),
      null
    );
    assert.equal(
      parseReopenResponse(
        { data: { ...base, resolved_at: '2026-12-06T00:00:00Z' } },
        TICKET_ID,
        3,
        'c'
      ),
      null
    );
    assert.equal(
      parseReopenResponse({ data: { ...base, reply_id: 'not-a-uuid' } }, TICKET_ID, 3, 'c'),
      null
    );
    assert.equal(
      parseReopenResponse(
        { data: { ...base, id: 'c0000000-0000-0000-0000-0000000000ff' } },
        TICKET_ID,
        3,
        'c'
      ),
      null
    );
  });
});
