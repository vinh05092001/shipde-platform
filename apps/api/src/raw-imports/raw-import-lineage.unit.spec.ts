import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  decideSupersede,
  lineageView,
  MAX_REVISION,
  type RevisionLink,
  supersedeInput,
} from './raw-import-lineage';

const CARRIER = 'CARRIER_STATEMENT';
const file = (id = randomUUID(), source_type = CARRIER) => ({ id, source_type });
const link = (
  lineage_id: string,
  supersedes: string,
  replacement: string,
  revision: number
): RevisionLink => ({
  lineage_id,
  raw_source_file_id: replacement,
  supersedes_raw_source_file_id: supersedes,
  revision,
  linked_by_user_id: randomUUID(),
  created_at: new Date('2026-12-04T01:00:00Z'),
});

function rejects(fn: () => unknown, status: number, code: string) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    const body = err.getResponse() as { error: { code: string; fields?: { code: string }[] } };
    assert.ok(body.error.code === code || body.error.fields?.[0]?.code === code, body.error.code);
    return true;
  });
}

test('AC-IMP-01-13 the first link makes revision 2 of the current file, the next one revision 3', () => {
  const [a, b, c] = [file(), file(), file()];
  assert.deepEqual(decideSupersede(a, b, []), { kind: 'create', lineageId: a.id, revision: 2 });
  const ab = link(a.id, a.id, b.id, 2);
  // Links naming B or C: only A→B names B.
  assert.deepEqual(decideSupersede(b, c, [ab]), { kind: 'create', lineageId: a.id, revision: 3 });
});

test('AC-IMP-01-14 replay, already superseded, already in a chain, other type and a full chain', () => {
  const [a, b, c, d] = [file(), file(), file(), file()];
  const ab = link(a.id, a.id, b.id, 2);
  assert.deepEqual(decideSupersede(a, b, [ab]), { kind: 'replay' });
  rejects(() => decideSupersede(a, c, [ab]), 409, 'RAW_IMPORT_ALREADY_SUPERSEDED');
  // B already replaced A, so it cannot also replace D; nor can the superseded A come back.
  rejects(() => decideSupersede(d, b, [ab]), 409, 'RAW_IMPORT_ALREADY_IN_LINEAGE');
  rejects(() => decideSupersede(b, a, [ab]), 409, 'RAW_IMPORT_ALREADY_IN_LINEAGE');
  rejects(
    () => decideSupersede(a, file(undefined, 'BANK_STATEMENT'), []),
    409,
    'RAW_IMPORT_SOURCE_TYPE_MISMATCH'
  );
  const head = link(a.id, randomUUID(), c.id, MAX_REVISION);
  rejects(() => decideSupersede(c, d, [head]), 409, 'RAW_IMPORT_LINEAGE_FULL');
  const below = link(a.id, randomUUID(), c.id, MAX_REVISION - 1);
  assert.deepEqual(decideSupersede(c, d, [below]), {
    kind: 'create',
    lineageId: a.id,
    revision: MAX_REVISION,
  });
});

test('AC-IMP-01-15 the body is exactly one UUID field and errors never echo the value', () => {
  const id = randomUUID();
  assert.equal(supersedeInput({ replacement_raw_import_id: id.toUpperCase() }), id);
  for (const body of [null, [], 'x', 1]) rejects(() => supersedeInput(body), 400, 'INVALID_JSON');
  rejects(() => supersedeInput({ replacement_raw_import_id: id, note: 'x' }), 400, 'UNKNOWN_FIELD');
  rejects(() => supersedeInput({ ['__proto__']: 1 }), 400, 'UNKNOWN_FIELD');
  rejects(() => supersedeInput({}), 400, 'REQUIRED');
  for (const value of ['0912345678', 7, null, `${id}x`]) {
    try {
      supersedeInput({ replacement_raw_import_id: value });
      assert.fail('accepted');
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 400);
      assert.doesNotMatch(JSON.stringify(err.getResponse()), /0912345678/);
    }
  }
});

test('AC-IMP-01-16 every file of a chain reads the same lineage with its own revision', () => {
  const [a, b, c] = [file(), file(), file()];
  const links = [link(a.id, a.id, b.id, 2), link(a.id, b.id, c.id, 3)];
  const views = [a, b, c].map((f) => lineageView(f.id, a, links)!);
  assert.deepEqual(
    views.map((v) => [v.revision, v.is_current]),
    [
      [1, false],
      [2, false],
      [3, true],
    ]
  );
  for (const v of views) {
    assert.equal(v.lineage.lineage_id, a.id);
    assert.equal(v.lineage.current_raw_import_id, c.id);
    assert.deepEqual(v.lineage, views[0].lineage);
  }
  const [r1, r2, r3] = views[0].lineage.revisions;
  assert.deepEqual(
    [r1.supersedes_raw_import_id, r1.superseded_by_raw_import_id, r1.linked_at],
    [null, b.id, null]
  );
  assert.deepEqual([r2.supersedes_raw_import_id, r2.superseded_by_raw_import_id], [a.id, c.id]);
  assert.equal(r3.superseded_by_raw_import_id, null);
  assert.equal(r3.linked_at, '2026-12-04T01:00:00.000Z');
  const alone = lineageView(a.id, a, [])!;
  assert.deepEqual(
    [alone.revision, alone.is_current, alone.lineage.revisions.length],
    [1, true, 1]
  );
  assert.equal(lineageView(randomUUID(), a, links), null);
});
