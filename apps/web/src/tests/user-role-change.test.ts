import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialInviteForm, getGrantableRoles } from '../components/forms/InviteUserModal';
import {
  customRolePatch,
  initialEditRole,
  isEditableRole,
  ownerRemovalNotice,
  roleToSend,
} from '../features/user-list/user-role-change';

test('custom role PATCH distinguishes assignment, replacement, omission and clearing', () => {
  const first = '40000000-0000-4000-8000-000000000001';
  const second = '40000000-0000-4000-8000-000000000002';
  assert.deepEqual(customRolePatch(null, first), { custom_role_id: first });
  assert.deepEqual(customRolePatch(first, second), { custom_role_id: second });
  assert.deepEqual(customRolePatch(first, first), {});
  assert.deepEqual(customRolePatch(undefined, null), {});
  assert.deepEqual(customRolePatch(first, null), { custom_role_id: null });
});

test('a FINANCE or unknown role stays read-only and is never replaced on save', () => {
  assert.equal(isEditableRole('FINANCE'), false);
  assert.deepEqual(initialEditRole('FINANCE'), { role: 'FINANCE', readOnly: true });
  assert.deepEqual(initialEditRole('OPS_CSKH'), { role: 'OPS_CSKH', readOnly: false });
  assert.deepEqual(initialEditRole(undefined), { role: '', readOnly: true });
  // The dialog keeps FINANCE, so nothing is sent; a stray non-editable value is never sent either.
  assert.equal(roleToSend('FINANCE', 'FINANCE'), undefined);
  assert.equal(roleToSend('FINANCE', 'PLATFORM_ADMIN'), undefined);
  assert.equal(roleToSend('OPS_CSKH', 'OPS_CSKH'), undefined);
  assert.equal(roleToSend('OPS_CSKH', 'WAREHOUSE'), 'WAREHOUSE');
});

test('removing the OWNER role asks for confirmation; self-demotion warns about immediate loss', () => {
  assert.equal(ownerRemovalNotice({ currentRole: 'OWNER', nextRole: 'OWNER', isSelf: true }), null);
  assert.equal(
    ownerRemovalNotice({ currentRole: 'OPS_CSKH', nextRole: 'OWNER', isSelf: false }),
    null
  );
  const self = ownerRemovalNotice({ currentRole: 'OWNER', nextRole: 'OPS_CSKH', isSelf: true });
  assert.ok(self);
  assert.match(self.title, /chính mình/);
  assert.match(self.body, /mất quyền Chủ shop ngay lập tức/);
  assert.match(self.body, /CSKH \/ Vận hành/);
  const other = ownerRemovalNotice({
    currentRole: 'OWNER',
    nextRole: 'ACCOUNTANT',
    isSelf: false,
    targetName: 'Nguyễn Văn B',
  });
  assert.ok(other);
  assert.match(other.body, /^Nguyễn Văn B sẽ chuyển sang vai trò "Kế toán"/);
  assert.equal(other.confirmLabel, 'Xác nhận gỡ quyền Chủ shop');
});

test('the invite form resets to blank values after a sent invitation', () => {
  assert.deepEqual(initialInviteForm(getGrantableRoles('OWNER')), {
    channel: 'email',
    email: '',
    phone: '',
    role: 'OPS_CSKH',
    storeScopeInput: '',
    whScopeInput: '',
  });
  assert.equal(initialInviteForm(getGrantableRoles('WAREHOUSE')).role, 'WAREHOUSE');
});
