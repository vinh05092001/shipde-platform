import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { landingPathForRole, loginErrorCopy, noteSignIn, takeSignIn } from './landing';

describe('first landing after sign-in', () => {
  test('Platform Admin opens the admin area; every shop role opens its role overview', () => {
    assert.equal(landingPathForRole('PLATFORM_ADMIN'), '/admin');
    for (const role of ['OWNER', 'OPS_CSKH', 'WAREHOUSE', 'ACCOUNTANT']) {
      assert.equal(landingPathForRole(role), '/dashboard');
    }
  });

  test('a noted sign-in is taken once, so later console visits stay on the console', () => {
    assert.equal(takeSignIn(), false);
    noteSignIn();
    assert.equal(takeSignIn(), true);
    assert.equal(takeSignIn(), false);
  });
});

describe('sign-in error copy', () => {
  test('known codes say how to recover; unknown codes keep the server text', () => {
    assert.ok(loginErrorCopy('INVALID_CREDENTIALS', 'x').includes('Quên mật khẩu'));
    assert.ok(loginErrorCopy('NETWORK_ERROR', 'x').includes('Kiểm tra mạng'));
    assert.ok(loginErrorCopy('AUTH_OTP_LOGIN_DISABLED', 'x').includes('mật khẩu'));
    assert.equal(loginErrorCopy('SOMETHING_ELSE', 'Thông điệp máy chủ'), 'Thông điệp máy chủ');
    assert.equal(loginErrorCopy(undefined, 'Thông điệp máy chủ'), 'Thông điệp máy chủ');
  });
});
