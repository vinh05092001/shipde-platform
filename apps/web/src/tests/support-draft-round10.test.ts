import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { beforeEach, test } from 'node:test';
import {
  attachDraft,
  editDraft,
  getDraftSnapshot,
  pauseDraft,
  resetDraftStore,
} from '@/features/support/draft-store';
import { createSupportCommand } from '@/features/support/support-command';
import { sendCreate } from '@/features/support/useSupportCreate';

// FEAT-COM-08 B, review round 10 (D8): a create's 201 clears the draft text in the same synchronous
// step that checks the stored session, never later in a React effect; and the published conflict
// schema requires discarded_by_create on every DRAFT_DISCARDED answer.
const local = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  },
});
const signIn = (token: string, merchantId = 'm') => {
  local.set('shipde_session_ref', token);
  local.set('shipde_merchant', JSON.stringify({ id: merchantId }));
  return { token, merchantId, userId: 'u' };
};

function transport() {
  const sent: string[] = [];
  const pending: Array<(r: Response) => void> = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    sent.push(init.method ?? 'GET');
    return new Promise<Response>((resolve) => pending.push(resolve));
  }) as typeof fetch;
  return { sent, answer: (index: number, res: Response) => pending[index](res) };
}

const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const TICKET = '9d4c7a2e-3f1b-4a6c-8e5d-7b2a1c9f0e3d';
const SUBJECT = 'Không in được nhãn GHN';
const DESCRIPTION = 'Máy in báo lỗi khi in nhãn vận đơn.';
const WRITER = '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f';
const command = () =>
  createSupportCommand(SUBJECT, DESCRIPTION, { version: null, writer: WRITER })!;

/** A signed-in form with unsaved text, locked for the create. */
async function typed() {
  const net = transport();
  const owner = signIn('alice');
  attachDraft(owner, () => {});
  await settle();
  net.answer(
    0,
    json(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false }, meta })
  );
  await settle();
  editDraft({ subject: SUBJECT, description: DESCRIPTION });
  pauseDraft(true);
  return { net, owner };
}

beforeEach(() => {
  local.clear();
  resetDraftStore();
});

test('P1-1: the 201 clears the draft text when its session check passes, not in a later render', async () => {
  const { net, owner } = await typed();
  const create = sendCreate(owner, command(), new AbortController().signal, () => {});
  await settle();
  assert.deepEqual(net.sent, ['GET', 'POST']);
  net.answer(1, json(201, { data: { id: TICKET }, meta }));
  const created = await create;
  assert.equal(created?.id, TICKET);
  // Nothing else ran (no React effect): the text is already ended in the store.
  const s = getDraftSnapshot();
  assert.deepEqual([s.values.subject, s.dirty], ['', false], 'cleared with the session check');
});

test('P1-1: a 201 that arrives after another tab signed in leaves the draft text alone', async () => {
  const { net, owner } = await typed();
  const create = sendCreate(owner, command(), new AbortController().signal, () => {});
  await settle();
  signIn('bob', 'm2');
  net.answer(1, json(201, { data: { id: TICKET }, meta }));
  assert.equal(await create, null);
  assert.equal(getDraftSnapshot().values.subject, SUBJECT, 'not cleared for a session not stored');
});

test('P1-2: the FormDraftConflict schema requires discarded_by_create on DRAFT_DISCARDED', () => {
  const spec = readFileSync(
    path.resolve(
      process.cwd(),
      process.cwd().endsWith('web') ? '../..' : '.',
      'docs/product-spec/contracts/openapi.yaml'
    ),
    'utf-8'
  );
  const start = spec.indexOf('\n    FormDraftConflict:\n');
  assert.ok(start > 0, 'schema present');
  const end = spec.indexOf('\n    FormDraftResponse:\n', start);
  const block = spec.slice(start, end);
  const variants = block.split(/\n\s+- type: object\n/).slice(1);
  const discarded = variants.find((v) => v.includes('const: DRAFT_DISCARDED'));
  assert.ok(discarded, 'a DRAFT_DISCARDED variant');
  assert.match(
    discarded,
    /required: \[code, current_version, discarded_version, discarded_by_create\]/,
    'discarded_version and discarded_by_create are required there'
  );
  assert.match(discarded, /current_version: \{ type: 'null'/);
  const conflict = variants.find((v) => v.includes('const: CONFLICT'));
  assert.ok(
    conflict && !conflict.includes('discarded_by_create'),
    'CONFLICT has no tombstone fields'
  );
});
