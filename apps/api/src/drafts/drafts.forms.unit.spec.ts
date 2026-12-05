import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { draftDiscardVersion, draftForm, draftSave } from './drafts.forms';

function rejected(run: () => unknown, field: string) {
  assert.throws(run, (err: { getStatus(): number; getResponse(): unknown }) => {
    const body = err.getResponse() as { error: { code: string; fields: { field: string }[] } };
    assert.equal(err.getStatus(), 400);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(
      body.error.fields.map((f) => f.field),
      [field]
    );
    return true;
  });
}

test('AC-COM-08-05 a draft accepts only the closed field list of a supported form', () => {
  const form = draftForm('support_request');
  assert.equal(form.permission, 'support:request_create');
  assert.deepEqual(draftSave(form, { version: null, fields: { subject: '' } }), {
    version: null,
    fields: { subject: '' },
    writer: null,
  });
  assert.deepEqual(draftSave(form, { version: 3, fields: { description: 'x'.repeat(5000) } }), {
    version: 3,
    fields: { description: 'x'.repeat(5000) },
    writer: null,
  });
  // D8: the saving form instance's id, a UUID, so its own create discards what it saved.
  const writer = '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f';
  assert.equal(draftSave(form, { version: null, fields: {}, writer }).writer, writer);
  rejected(() => draftSave(form, { version: null, fields: {}, writer: 'tab-a' }), 'writer');
  rejected(() => draftSave(form, { version: null, fields: {}, writer: 7 }), 'writer');
  rejected(() => draftForm('order_create'), 'form_key');
  rejected(() => draftForm('__proto__'), 'form_key');
  rejected(() => draftSave(form, null), 'body');
  rejected(() => draftSave(form, { version: null, fields: {}, owner: 'x' }), 'owner');
  rejected(() => draftSave(form, { version: null, fields: {}, '': 'x' }), 'body');
  rejected(() => draftSave(form, { fields: {} }), 'version');
  rejected(() => draftSave(form, { version: 0, fields: {} }), 'version');
  rejected(() => draftSave(form, { version: '1', fields: {} }), 'version');
  rejected(() => draftSave(form, { version: null, fields: [] }), 'fields');
  rejected(
    () => draftSave(form, { version: null, fields: { password: 'secret' } }),
    'fields.password'
  );
  rejected(
    () => draftSave(form, { version: 1, fields: { subject: { nested: true } } }),
    'fields.subject'
  );
  rejected(
    () => draftSave(form, { version: 1, fields: { subject: 'x'.repeat(201) } }),
    'fields.subject'
  );
});

test('D8 a DELETE names the version it discards: absent is none, anything else malformed is 400', () => {
  assert.equal(draftDiscardVersion({}), null);
  assert.equal(draftDiscardVersion({ version: '7' }), 7);
  assert.equal(draftDiscardVersion({ version: '9007199254740991' }), Number.MAX_SAFE_INTEGER);
  for (const version of ['0', '07', '-1', '1.0', '1e3', '', ' 1', '9007199254740992', ['1', '2']]) {
    rejected(() => draftDiscardVersion({ version }), 'version');
  }
});
