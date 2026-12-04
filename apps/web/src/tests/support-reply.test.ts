import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { SupportRequestError } from '@/features/support/support-api';
import { createReplyCommand, replyOutcome, replyProblem } from '@/features/support/support-reply';
import { fetchReplies, postReply } from '@/features/support/support-thread-api';

// FEAT-SUP-01 Slice B2, AC-SUP-11 thread part (B2.2 to B2.4).
const TICKET = 'c0000000-0000-0000-0000-00000000000a';
const OTHER = 'c0000000-0000-0000-0000-00000000000b';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const reply = (over: Record<string, unknown> = {}) => ({
  id: 'd0000000-0000-0000-0000-000000000001',
  request_id: TICKET,
  author_role: 'SHIPDE_OPERATOR',
  message: 'Chúng tôi đang kiểm tra.',
  created_at: '2026-12-02T04:00:00.000Z',
  ...over,
});

type Sent = { url: string; init: RequestInit };
function answer(status: number, body: unknown, sent: Sent[] = []) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}
const signal = () => new AbortController().signal;

test('B2.3 validation: blank and over 5000 code points are refused, text is kept as typed', () => {
  assert.ok(replyProblem('   '));
  assert.ok(replyProblem('a'.repeat(5001)));
  assert.equal(replyProblem('😀'.repeat(5000)), null);
  assert.equal(createReplyCommand(' \n'), null);
  const command = createReplyCommand('  Đã thử lại  ');
  assert.equal(command?.message, '  Đã thử lại  ');
  assert.match(command?.idempotencyKey ?? '', /^[0-9a-f]{32}$/);
  assert.notEqual(createReplyCommand('x')?.idempotencyKey, command?.idempotencyKey);
});

test('B2.3 send: the command key and message go out; a 201 for this ticket is the reply', async () => {
  const sent: Sent[] = [];
  answer(201, { data: reply({ author_role: 'SHOP' }), meta: { correlation_id: 'c' } }, sent);
  const command = createReplyCommand('Cảm ơn')!;
  const created = await postReply('t', TICKET, command, signal());
  assert.equal(created.author_role, 'SHOP');
  const headers = sent[0].init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], command.idempotencyKey);
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), { message: 'Cảm ơn' });
  assert.ok(sent[0].url.endsWith(`/support/requests/${TICKET}/replies`));
});

test('B2.3 send: a 201 for another ticket or without a reply is uncertain', async () => {
  for (const body of [{ data: reply({ request_id: OTHER }) }, { data: {} }, 'not json']) {
    answer(201, body);
    await assert.rejects(
      postReply('t', TICKET, createReplyCommand('x')!, signal()),
      (e: unknown) => e instanceof SupportRequestError && e.kind === 'unavailable'
    );
  }
});

test('B2.3 outcomes: only 400 and 409 settle; 403 locks and keeps an uncertain send', () => {
  const err = (kind: SupportRequestError['kind'], code: string | null = null) =>
    new SupportRequestError(kind, 'c', code);
  assert.deepEqual(replyOutcome(err('unavailable'), false), {
    keep: true,
    uncertain: true,
    locked: false,
    resolved: false,
  });
  assert.equal(replyOutcome(err('not_found'), false).keep, true);
  assert.equal(replyOutcome(err('rejected'), true).keep, false);
  assert.equal(replyOutcome(err('rejected'), true).uncertain, false);
  assert.equal(replyOutcome(err('conflict', 'IDEMPOTENCY_CONFLICT'), true).keep, false);
  assert.equal(replyOutcome(err('conflict', 'SUPPORT_REQUEST_RESOLVED'), false).resolved, true);
  const concurrent = replyOutcome(err('conflict', 'CONCURRENT_MODIFICATION'), true);
  assert.equal(concurrent.keep, true);
  assert.equal(concurrent.uncertain, true);
  const forbidden = replyOutcome(err('forbidden'), true);
  assert.deepEqual([forbidden.locked, forbidden.keep, forbidden.uncertain], [true, true, true]);
  assert.equal(replyOutcome(err('forbidden'), false).keep, false);
});

test('B2.3 the 409 code is read from the body; the kind still comes from the status', async () => {
  answer(409, { error: { code: 'SUPPORT_REQUEST_RESOLVED', message: 'SERVER' } });
  await assert.rejects(postReply('t', TICKET, createReplyCommand('x')!, signal()), (e: unknown) => {
    assert.ok(e instanceof SupportRequestError);
    assert.equal(e.kind, 'conflict');
    assert.equal(e.code, 'SUPPORT_REQUEST_RESOLVED');
    return true;
  });
  answer(409, 'broken');
  await assert.rejects(
    postReply('t', TICKET, createReplyCommand('x')!, signal()),
    (e: unknown) => e instanceof SupportRequestError && e.kind === 'conflict' && e.code === null
  );
});

test('B2.2 thread: replies of this ticket only, any malformed reply fails the read', async () => {
  const sent: Sent[] = [];
  answer(200, { data: [reply()], meta: { correlation_id: 'c', limit: 100, offset: 0 } }, sent);
  const replies = await fetchReplies('t', TICKET, 100, signal(), 'web-r');
  assert.equal(replies.length, 1);
  assert.ok(sent[0].url.endsWith('/replies?limit=100&offset=100'));
  answer(200, { data: [reply(), reply({ request_id: OTHER })] });
  await assert.rejects(fetchReplies('t', TICKET, 0, signal(), 'web-r'), SupportRequestError);
  answer(200, { data: [reply({ author_role: 'ADMIN' })] });
  await assert.rejects(fetchReplies('t', TICKET, 0, signal(), 'web-r'), SupportRequestError);
});
