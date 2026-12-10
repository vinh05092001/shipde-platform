import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  attachDraft,
  draftClaim,
  draftSubmitted,
  editDraft,
  flushDraft,
  getDraftSnapshot,
  resetDraftStore,
} from '@/features/support/draft-store';
import { postSupportRequest } from '@/features/support/support-api';
import { createSupportCommand } from '@/features/support/support-command';

// FEAT-COM-08 B, review round 7 (D8): the create discards the draft on the server, in the
// transaction that makes the ticket. The client sends no DELETE after it and matches no text.
const local = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  },
});
const signIn = (token: string) => {
  local.set('shipde_session_ref', token);
  local.set('shipde_merchant', JSON.stringify({ id: 'm' }));
  return { token, merchantId: 'm', userId: 'u' };
};

function transport() {
  const sent: string[] = [];
  const bodies: Array<Record<string, unknown> | null> = [];
  const pending: Array<(r: Response | Error) => void> = [];
  globalThis.fetch = ((url: string, init: RequestInit) => {
    sent.push(`${init.method ?? 'GET'}${url.split(/support_request|support\/requests/)[1]}`);
    bodies.push(init.body ? JSON.parse(String(init.body)) : null);
    return new Promise<Response>((resolve, reject) =>
      pending.push((r) => (r instanceof Error ? reject(r) : resolve(r)))
    );
  }) as typeof fetch;
  return { sent, bodies, answer: (res: Response | Error) => pending.shift()!(res) };
}

const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const none = () =>
  json(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false }, meta });
const draft = (version: number, subject: string) =>
  json(200, {
    data: {
      form_key: 'support_request',
      version,
      fields: { subject, description: '' },
      saved_at: '2026-12-02T03:04:05.000Z',
      expires_at: '2026-12-09T03:04:05.000Z',
    },
    meta,
  });
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const X = 'Không in được nhãn GHN';

/** Signs in, reads no draft, types `subject` and saves it as version 1. */
async function saved(net: ReturnType<typeof transport>, subject: string) {
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft({ subject, description: '' });
  flushDraft(false);
  await settle();
  net.answer(draft(1, subject));
  await settle();
  return owner;
}

beforeEach(() => {
  local.clear();
  resetDraftStore();
});

test('P0: after the ticket, no DELETE is sent; tab B’s identical newer draft is offered', async () => {
  const net = transport();
  const owner = await saved(net, X);
  assert.deepEqual(draftClaim(owner), { version: 1, writer: net.bodies[1]?.writer });
  draftSubmitted(owner); // the create answered 201
  await settle();
  assert.equal(getDraftSnapshot().values.subject, '');
  // Tab A comes back while tab B holds the same text as version 3: it is offered, never erased.
  attachDraft(signIn('t2'), () => {});
  await settle();
  net.answer(draft(3, X));
  await settle();
  assert.deepEqual(net.sent, ['GET', 'PUT', 'GET']);
  assert.equal(getDraftSnapshot().offer?.draft.version, 3);
});

test('P1: the in-flight save of A carries the writer the create names; its late answer drops', async () => {
  const net = transport();
  const owner = await saved(net, 'base');
  editDraft({ subject: 'A', description: '' });
  flushDraft(false);
  await settle();
  editDraft({ subject: 'B', description: '' });
  const claim = draftClaim(owner);
  // PUT A is based on version 1 and sent by this form: the create's transaction discards the
  // draft it wrote (writer), or refuses it afterwards with DRAFT_DISCARDED (server, D8).
  assert.deepEqual(net.bodies[2], {
    version: 1,
    fields: { subject: 'A', description: '' },
    writer: claim.writer,
  });
  assert.equal(claim.version, 1);
  assert.match(claim.writer, UUID);
  draftSubmitted(owner);
  net.answer(draft(2, 'A')); // committed before the create; its answer arrives late
  await settle();
  assert.deepEqual(net.sent, ['GET', 'PUT', 'PUT'], 'no DELETE, no resave');
  assert.equal(getDraftSnapshot().values.subject, '');
  // The next form instance saves under a new writer id.
  assert.notEqual(draftClaim(owner).writer, claim.writer);
});

test('the create body carries the claim fixed at submit; a replay resends it unchanged', async () => {
  const net = transport();
  const command = createSupportCommand('Không in được', 'Máy in báo lỗi khi in nhãn.', {
    version: 4,
    writer: '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f',
  });
  assert.ok(command);
  for (let i = 0; i < 2; i += 1) {
    const sent = postSupportRequest('t1', command, new AbortController().signal);
    net.answer(json(201, { data: { id: '5e3a1c7d-2b4f-4e6a-8c9d-1f2e3a4b5c6d' }, meta }));
    await sent;
  }
  const expected = {
    subject: 'Không in được',
    description: 'Máy in báo lỗi khi in nhãn.',
    draft_version: 4,
    draft_writer: '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f',
    // Round 9: the create id is fixed with the command, so the replay body is identical.
    draft_create_id: command.draft?.createId,
  };
  assert.match(String(command.draft?.createId), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/);
  assert.deepEqual(net.bodies, [expected, expected]);
  const plain = createSupportCommand('Không in được', 'Máy in báo lỗi khi in nhãn.');
  void postSupportRequest('t1', plain!, new AbortController().signal);
  assert.deepEqual(Object.keys(net.bodies[2] ?? {}), ['subject', 'description']);
});
