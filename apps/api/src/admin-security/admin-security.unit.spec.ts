import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { enrollmentRequiredMessage, mustEnrollMfa } from '../auth/mfa-enrollment-policy';
import { mfaResetCommand, revokeCommand, settingsCommand } from './admin-security.input';
import { AdminSecurityService, assertOperator, type Operator } from './admin-security.service';

/** Minimal matcher so the spec runs under node:test as well as bun test. */
const expect = (actual: unknown) => ({
  toBe: (expected: unknown) => assert.strictEqual(actual, expected),
  toEqual: (expected: unknown) => assert.deepStrictEqual(actual, expected),
  toContain: (part: string) => assert.ok(String(actual).includes(part)),
  toHaveLength: (n: number) => assert.equal((actual as { length: number }).length, n),
  not: { toContain: (part: string) => assert.ok(!String(actual).includes(part)) },
});

const fieldOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const e = err as CanonicalApiException;
    assert.equal(e.getStatus(), 400);
    return e.fields?.[0];
  }
  throw new Error('expected a validation error');
};

describe('FEAT-ADM-07 command input', () => {
  const control = { expected_version: 3, reason: 'SHOP_REQUEST' };

  test('settings: accepts the flag with a reason and trims the note', () => {
    expect(
      settingsCommand({ ...control, require_mfa_all_staff: true, note: '  ticket 7 ' })
    ).toEqual({ ...control, require_mfa_all_staff: true, note: 'ticket 7' } as never);
    expect(settingsCommand({ ...control, require_mfa_all_staff: false, note: '   ' }).note).toBe(
      null
    );
  });

  test('settings: names the bad field and never echoes the value', () => {
    expect(fieldOf(() => settingsCommand(null))?.code).toBe('INVALID_JSON');
    expect(fieldOf(() => settingsCommand([]))?.code).toBe('INVALID_JSON');
    expect(fieldOf(() => settingsCommand({ ...control, require_mfa_all_staff: 1 }))?.field).toBe(
      'require_mfa_all_staff'
    );
    expect(
      fieldOf(() => settingsCommand({ ...control, require_mfa_all_staff: true, x: 1 }))?.code
    ).toBe('UNKNOWN_FIELD');
    const secret = 'NOT_A_REASON_SECRET';
    const field = fieldOf(() =>
      settingsCommand({ expected_version: 0, reason: secret, require_mfa_all_staff: true })
    );
    expect(field?.field).toBe('reason');
    expect(JSON.stringify(field)).not.toContain(secret);
  });

  test('change control: version range, note length counted in code points, control chars', () => {
    for (const expected_version of [-1, 1.5, '1', 2147483648, null]) {
      expect(fieldOf(() => mfaResetCommand({ ...control, expected_version }))?.field).toBe(
        'expected_version'
      );
    }
    expect(mfaResetCommand({ ...control, note: '😀'.repeat(500) }).note).toHaveLength(1000);
    expect(fieldOf(() => mfaResetCommand({ ...control, note: '😀'.repeat(501) }))?.code).toBe(
      'TOO_LONG'
    );
    expect(fieldOf(() => mfaResetCommand({ ...control, note: 'a\u0000b' }))?.field).toBe('note');
    expect(fieldOf(() => mfaResetCommand({ ...control, note: 5 }))?.field).toBe('note');
    expect(fieldOf(() => mfaResetCommand({ expected_version: 0 }))?.field).toBe('reason');
  });

  test('revoke: shop-wide by default, one user only by UUID', () => {
    expect(revokeCommand(control).user_id).toBe(null);
    const id = '0b6b1f9e-0c1d-4c1e-9d4b-1f2a3b4c5d6e';
    expect(revokeCommand({ ...control, user_id: id }).user_id).toBe(id);
    expect(fieldOf(() => revokeCommand({ ...control, user_id: 'abc' }))?.field).toBe('user_id');
  });
});

describe('FEAT-ADM-07 login enrollment policy', () => {
  const reader = (row: unknown) => ({ user: { findFirst: async () => row as never } });
  const staff = { id: 'u', role: 'OPS_CSKH', merchant_id: 'm' };

  test('owners always enroll; shopless users never', async () => {
    expect(await mustEnrollMfa(reader(null), { ...staff, role: 'OWNER' })).toBe(true);
    expect(await mustEnrollMfa(reader(null), { ...staff, merchant_id: null })).toBe(false);
  });

  test('staff enroll when the shop requires it or after a platform reset', async () => {
    const row = (flag: boolean, at: Date | null) => ({
      mfa_enrollment_required_at: at,
      merchant: { require_mfa_all_staff: flag },
    });
    expect(await mustEnrollMfa(reader(row(false, null)), staff)).toBe(false);
    expect(await mustEnrollMfa(reader(row(true, null)), staff)).toBe(true);
    expect(await mustEnrollMfa(reader(row(false, new Date())), staff)).toBe(true);
    expect(await mustEnrollMfa(reader(null), staff)).toBe(true);
  });

  test('a failed read fails closed', async () => {
    const broken = {
      user: {
        findFirst: async () => {
          throw new Error('db down');
        },
      },
    };
    await assert.rejects(mustEnrollMfa(broken as never, staff), /db down/);
  });

  test('the message says why', () => {
    expect(enrollmentRequiredMessage('OWNER')).toContain('Owner');
    expect(enrollmentRequiredMessage('OPS_CSKH')).toContain('mọi nhân viên');
  });
});

describe('FEAT-ADM-07 operator check', () => {
  const actor: Operator = { userId: 'a', sessionId: 's', sessionTokenHash: 'h' };
  const tx = (row: unknown) => ({ deviceSession: { findFirst: async () => row } }) as never;
  const admin = (over: Record<string, unknown> = {}) => ({
    merchant_id: null,
    auth_assurance: 'MFA',
    mfa_verified_at: new Date(),
    user: { merchant_id: null, role: 'PLATFORM_ADMIN', status: 'active' },
    ...over,
  });
  const code = async (row: unknown) => {
    try {
      await assertOperator(tx(row), actor);
      return 'OK';
    } catch (err) {
      return (err as CanonicalApiException).code;
    }
  };

  test('needs a live, shopless, active platform admin session that passed MFA', async () => {
    expect(await code(admin())).toBe('OK');
    expect(await code(null)).toBe('SESSION_INVALID');
    expect(await code(admin({ merchant_id: 'm' }))).toBe('FORBIDDEN');
    expect(
      await code(admin({ user: { merchant_id: 'm', role: 'PLATFORM_ADMIN', status: 'active' } }))
    ).toBe('FORBIDDEN');
    expect(
      await code(admin({ user: { merchant_id: null, role: 'OWNER', status: 'active' } }))
    ).toBe('FORBIDDEN');
    expect(
      await code(
        admin({ user: { merchant_id: null, role: 'PLATFORM_ADMIN', status: 'suspended' } })
      )
    ).toBe('FORBIDDEN');
    expect(await code(admin({ auth_assurance: 'PASSWORD' }))).toBe('MFA_FRESH_AUTH_REQUIRED');
    expect(await code(admin({ mfa_verified_at: new Date(Date.now() - 31 * 60 * 1000) }))).toBe(
      'MFA_FRESH_AUTH_REQUIRED'
    );
  });

  test('a write observes a session revocation that commits while it waits for the actor lock', async () => {
    const locks: string[] = [];
    let revoked = false;
    let shopRead = false;
    const transaction = {
      $queryRaw: async (query: TemplateStringsArray) => {
        const table = query.join(' ').match(/FROM (\w+)/)?.[1];
        assert.ok(table);
        locks.push(table);
        if (table === 'device_sessions') revoked = true;
        return [{ security_version: 0 }];
      },
      deviceSession: { findFirst: async () => (revoked ? null : admin()) },
      merchant: {
        findUniqueOrThrow: async () => {
          shopRead = true;
          return { require_mfa_all_staff: false };
        },
      },
    };
    const db = {
      $transaction: async (work: (tx: typeof transaction) => unknown) => work(transaction),
    };
    const service = new AdminSecurityService(db as never, {} as never);
    await assert.rejects(
      service.updateSettings(
        '00000000-0000-0000-0000-000000000001',
        actor,
        { expected_version: 0, require_mfa_all_staff: true, reason: 'SHOP_REQUEST', note: null },
        'test-correlation'
      ),
      (err: unknown) => err instanceof CanonicalApiException && err.code === 'SESSION_INVALID'
    );
    assert.deepEqual(locks, ['merchants', 'users', 'device_sessions']);
    assert.equal(shopRead, false);
  });
});
