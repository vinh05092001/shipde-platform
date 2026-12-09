import { describe, it, beforeEach, before } from 'node:test';
import * as assert from 'node:assert';
import { createHash } from 'node:crypto';
import {
  MeService,
  DEFAULT_NOTIFICATION_PREFERENCES,
  isValidIanaTimezone,
  normalizeVietnamesePhone,
} from './me.service';
import { CanonicalApiException } from '../auth/auth.service';
import { hashPassword } from '../auth/password.util';

const CURRENT_PASSWORD = 'CurrentPassword123!';
let CURRENT_PASSWORD_HASH = '';

function createMockPrismaService() {
  const users: any[] = [];
  const auditLogs: any[] = [];
  const merchants: any[] = [];
  const sessions: any[] = [];
  const tokens: any[] = [];
  const phoneMutationOrder: string[] = [];

  const matchesWhere = (row: any, where: any) =>
    Object.entries(where || {}).every(([key, cond]: [string, any]) => {
      if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
        if ('not' in cond) return row[key] !== cond.not;
        if ('in' in cond) return cond.in.includes(row[key]);
        if ('gt' in cond) return row[key] > cond.gt;
      }
      return row[key] === cond;
    });

  const mockTx = {
    $queryRaw: async (_query: TemplateStringsArray, userId: string, merchantId: string | null) => {
      phoneMutationOrder.push('user-lock');
      return users.filter((user) => user.id === userId && user.merchant_id === merchantId);
    },
    verificationToken: {
      create: async ({ data }: any) => {
        const row = {
          id: `vt-${tokens.length + 1}`,
          consumed_at: null,
          created_at: new Date(),
          ...data,
        };
        tokens.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        phoneMutationOrder.push('token-update');
        const rows = tokens.filter((t) => matchesWhere(t, where));
        rows.forEach((t) => Object.assign(t, data));
        return { count: rows.length };
      },
    },
    deviceSession: {
      updateMany: async ({ where, data }: any) => {
        const rows = sessions.filter((t) => matchesWhere(t, where));
        rows.forEach((t) => Object.assign(t, data));
        return { count: rows.length };
      },
    },
    user: {
      updateMany: async ({ where, data }: any) => {
        const rows = users.filter((u) => matchesWhere(u, where));
        rows.forEach((u) => Object.assign(u, data));
        return { count: rows.length };
      },
      update: async ({ where, data, include }: any) => {
        const idx = users.findIndex((u) => u.id === where.id);
        if (idx === -1) throw new Error('User not found');
        users[idx] = { ...users[idx], ...data, updated_at: new Date() };
        const result = { ...users[idx] };
        if (include?.merchant) {
          result.merchant = merchants.find((m) => m.id === result.merchant_id) || null;
        }
        return result;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        const entry = {
          id: `audit-${Date.now()}-${Math.random()}`,
          ...data,
          created_at: new Date(),
        };
        auditLogs.push(entry);
        return entry;
      },
    },
  };

  return {
    users,
    auditLogs,
    merchants,
    user: {
      findUnique: async ({ where, include }: any) => {
        const u = users.find((user) => user.id === where.id);
        if (!u) return null;
        const res = { ...u };
        if (include?.merchant) {
          res.merchant = merchants.find((m) => m.id === res.merchant_id) || null;
        }
        return res;
      },
      findFirst: async ({ where }: any) => {
        return (
          users.find((user) => {
            if (where.phone?.in && !where.phone.in.includes(user.phone)) return false;
            if (typeof where.phone === 'string' && user.phone !== where.phone) return false;
            if (where.id?.not && user.id === where.id.not) return false;
            return true;
          }) || null
        );
      },
      update: mockTx.user.update,
    },
    sessions,
    tokens,
    phoneMutationOrder,
    verificationToken: {
      ...mockTx.verificationToken,
      findFirst: async ({ where }: any) =>
        tokens
          .filter((t) => matchesWhere(t, where))
          .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0] || null,
      update: async ({ where, data }: any) => {
        const row = tokens.find((t) => t.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
    auditLog: {
      create: mockTx.auditLog.create,
    },
    $transaction: async (fn: any) => fn(mockTx),
  };
}

describe('MeService Unit Tests (FEAT-PRO-01)', () => {
  let mockPrisma: ReturnType<typeof createMockPrismaService>;
  let meService: MeService;

  const TEST_MERCHANT_ID = 'm-test-1111';
  const TEST_USER_ID = 'u-test-2222';
  const OTHER_USER_ID = 'u-other-3333';

  const sentMessages: any[] = [];

  before(async () => {
    CURRENT_PASSWORD_HASH = await hashPassword(CURRENT_PASSWORD);
  });

  beforeEach(() => {
    mockPrisma = createMockPrismaService();
    sentMessages.length = 0;
    meService = new MeService(mockPrisma as any, undefined, {
      sendVerification: async (msg: any) => {
        sentMessages.push(msg);
        return { success: true, messageId: 'test' };
      },
    } as any);

    mockPrisma.merchants.push({
      id: TEST_MERCHANT_ID,
      name: 'Shop Cưng Của Mẹ',
    });

    mockPrisma.users.push({
      id: TEST_USER_ID,
      merchant_id: TEST_MERCHANT_ID,
      email: 'user@example.com',
      phone: '0901234567',
      phone_verified_at: new Date('2026-01-01T00:00:00Z'),
      password_hash: CURRENT_PASSWORD_HASH,
      full_name: 'Nguyễn Văn A',
      role: 'OPS_CSKH',
      status: 'ACTIVE',
      avatar_url: null,
      language: 'vi',
      timezone: 'Asia/Ho_Chi_Minh',
      default_warehouse_id: 'wh-1',
      store_scopes: ['store-1'],
      warehouse_scopes: ['wh-1', 'wh-2'],
      custom_role_id: null,
      notification_preferences: DEFAULT_NOTIFICATION_PREFERENCES,
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
    });

    mockPrisma.users.push({
      id: OTHER_USER_ID,
      merchant_id: TEST_MERCHANT_ID,
      email: 'other@example.com',
      phone: '0987654321',
      full_name: 'Trần Thị B',
      role: 'WAREHOUSE',
      status: 'ACTIVE',
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
    });
  });

  it('AC-PRO-01-01: Retrieves authenticated user profile with merchant metadata and preferences', async () => {
    const res = await meService.getMe(TEST_USER_ID, 'corr-1');
    assert.strictEqual(res.data.id, TEST_USER_ID);
    assert.strictEqual(res.data.email, 'user@example.com');
    assert.strictEqual(res.data.full_name, 'Nguyễn Văn A');
    assert.strictEqual(res.data.language, 'vi');
    assert.strictEqual(res.data.timezone, 'Asia/Ho_Chi_Minh');
    assert.strictEqual(res.data.default_warehouse_id, 'wh-1');
    assert.strictEqual(res.data.merchant?.name, 'Shop Cưng Của Mẹ');
    assert.strictEqual(res.meta.correlation_id, 'corr-1');
  });

  it('AC-PRO-01-02: Updates full name, phone number, and avatar URL with audit log', async () => {
    const res = await meService.updateMe(
      TEST_USER_ID,
      {
        full_name: 'Nguyễn Văn Đã Đổi Tên',
        phone: '0933445566',
        avatar_url: 'https://example.com/avatar.png',
        current_password: CURRENT_PASSWORD,
      },
      '127.0.0.1',
      'corr-2'
    );

    assert.strictEqual(res.data.full_name, 'Nguyễn Văn Đã Đổi Tên');
    assert.strictEqual(res.data.phone, '0933445566');
    assert.strictEqual(res.data.avatar_url, 'https://example.com/avatar.png');

    // Verify audit log created
    assert.strictEqual(mockPrisma.auditLogs.length, 2);
    const log = mockPrisma.auditLogs.find((l) => l.action === 'PROFILE_UPDATED');
    assert.strictEqual(log.action, 'PROFILE_UPDATED');
    assert.strictEqual(log.user_id, TEST_USER_ID);
    assert.strictEqual(log.new_value.full_name, 'Nguyễn Văn Đã Đổi Tên');
    assert.strictEqual(log.old_value.full_name, 'Nguyễn Văn A');
  });

  it('AC-PRO-01-03: Rejects duplicate phone number with 409 PHONE_ALREADY_EXISTS', async () => {
    await assert.rejects(
      async () => {
        await meService.updateMe(
          TEST_USER_ID,
          { phone: '0987654321' }, // Owned by OTHER_USER_ID
          '127.0.0.1',
          'corr-3'
        );
      },
      (err: any) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.strictEqual(err.getStatus(), 409);
        assert.strictEqual(err.code, 'PHONE_ALREADY_EXISTS');
        return true;
      }
    );
  });

  it('AC-PRO-01-04: Rejects invalid phone format with 400 INVALID_INPUT', async () => {
    await assert.rejects(
      async () => {
        await meService.updateMe(TEST_USER_ID, { phone: '12345' }, '127.0.0.1', 'corr-4');
      },
      (err: any) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.strictEqual(err.getStatus(), 400);
        assert.strictEqual(err.code, 'INVALID_INPUT');
        return true;
      }
    );
  });

  it('AC-PRO-01-05: Rejects privilege escalation attempts (role, store_scopes) with 403 PRIVILEGE_ESCALATION_DENIED', async () => {
    await assert.rejects(
      async () => {
        await meService.updateMe(TEST_USER_ID, { role: 'OWNER' } as any, '127.0.0.1', 'corr-5');
      },
      (err: any) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.strictEqual(err.getStatus(), 403);
        assert.strictEqual(err.code, 'PRIVILEGE_ESCALATION_DENIED');
        return true;
      }
    );

    // Verify user role was NOT changed
    const user = mockPrisma.users.find((u) => u.id === TEST_USER_ID);
    assert.strictEqual(user.role, 'OPS_CSKH');
  });

  it('AC-PRO-01-06: Updates language, timezone, and non-critical notification preferences', async () => {
    const res = await meService.updateMyPreferences(
      TEST_USER_ID,
      {
        language: 'en',
        timezone: 'Asia/Bangkok',
        notification_preferences: {
          channels: { email: true, in_app: false, push: true },
          digest_window_minutes: 30,
          subscriptions: {
            delivery_fail: false,
            rate_discrepancy: false,
          },
        },
      },
      '127.0.0.1',
      'corr-6'
    );

    assert.strictEqual(res.data.language, 'en');
    assert.strictEqual(res.data.timezone, 'Asia/Bangkok');
    const prefs = res.data.notification_preferences as {
      channels: { push: boolean };
      digest_window_minutes: number;
      subscriptions: Record<string, boolean>;
    };
    assert.strictEqual(prefs.channels.push, true);
    assert.strictEqual(prefs.digest_window_minutes, 30);
    assert.strictEqual(prefs.subscriptions.delivery_fail, false);
    // Critical alert remains true
    assert.strictEqual(prefs.subscriptions.security_alerts, true);

    // Verify audit log
    const log = mockPrisma.auditLogs.find((l) => l.action === 'PREFERENCES_UPDATED');
    assert.ok(log, 'PREFERENCES_UPDATED audit log must be recorded');
  });

  it('AC-PRO-01-07: Rejects attempts to disable critical alerts with 400 CANNOT_DISABLE_CRITICAL_NOTIFICATIONS', async () => {
    await assert.rejects(
      async () => {
        await meService.updateMyPreferences(
          TEST_USER_ID,
          {
            notification_preferences: {
              subscriptions: {
                security_alerts: false,
              },
            },
          },
          '127.0.0.1',
          'corr-7'
        );
      },
      (err: any) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.strictEqual(err.getStatus(), 400);
        assert.strictEqual(err.code, 'CANNOT_DISABLE_CRITICAL_NOTIFICATIONS');
        return true;
      }
    );
  });

  it('Owner shop-wide: a system Owner with empty warehouse_scopes can set a default warehouse', async () => {
    const owner = mockPrisma.users.find((u: any) => u.id === TEST_USER_ID);
    owner.role = 'OWNER';
    owner.custom_role_id = null;
    owner.warehouse_scopes = [];
    const res = await meService.updateMe(
      TEST_USER_ID,
      { default_warehouse_id: 'wh-owner-1' },
      '127.0.0.1',
      'corr-owner-wh'
    );
    assert.strictEqual(res.data.default_warehouse_id, 'wh-owner-1');
    const narrowed = mockPrisma.users.find((u: any) => u.id === TEST_USER_ID);
    narrowed.custom_role_id = 'r-custom';
    narrowed.warehouse_scopes = [];
    await assert.rejects(
      () =>
        meService.updateMe(
          TEST_USER_ID,
          { default_warehouse_id: 'wh-owner-2' },
          '127.0.0.1',
          'corr-owner-custom'
        ),
      (err: any) => err.code === 'WAREHOUSE_SCOPE_UNAUTHORIZED'
    );
  });

  it('AC-PRO-01-08: Rejects default warehouse assignment outside warehouse_scopes with 403 WAREHOUSE_SCOPE_UNAUTHORIZED', async () => {
    await assert.rejects(
      async () => {
        await meService.updateMe(
          TEST_USER_ID,
          { default_warehouse_id: 'wh-unauthorized-99' },
          '127.0.0.1',
          'corr-8'
        );
      },
      (err: any) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.strictEqual(err.getStatus(), 403);
        assert.strictEqual(err.code, 'WAREHOUSE_SCOPE_UNAUTHORIZED');
        return true;
      }
    );
  });

  describe('security-1208 P1-2: phone change needs re-auth and re-verification', () => {
    const CURRENT_SESSION = 's-current';

    beforeEach(() => {
      mockPrisma.sessions.push(
        { id: CURRENT_SESSION, user_id: TEST_USER_ID, status: 'ACTIVE' },
        { id: 's-other-device', user_id: TEST_USER_ID, status: 'ACTIVE' },
        { id: 's-other-user', user_id: OTHER_USER_ID, status: 'ACTIVE' }
      );
      mockPrisma.tokens.push({
        id: 'vt-old-login',
        user_id: TEST_USER_ID,
        channel: 'phone',
        purpose: 'LOGIN',
        identifier: '0901234567',
        consumed_at: null,
        created_at: new Date(),
      });
    });

    const expectCode = (code: string, status: number) => (err: any) => {
      assert.ok(err instanceof CanonicalApiException);
      assert.strictEqual(err.code, code);
      assert.strictEqual(err.getStatus(), status);
      return true;
    };

    it('refuses a phone change without the current password or fresh MFA', async () => {
      await assert.rejects(
        meService.updateMe(TEST_USER_ID, { phone: '0933445566' }, '127.0.0.1', 'c', {
          sessionId: CURRENT_SESSION,
          authAssurance: 'PASSWORD',
        }),
        expectCode('REAUTH_REQUIRED', 403)
      );
      const user = mockPrisma.users.find((u) => u.id === TEST_USER_ID);
      assert.strictEqual(user.phone, '0901234567');
      assert.ok(user.phone_verified_at);
    });

    it('refuses a wrong current password', async () => {
      await assert.rejects(
        meService.updateMe(
          TEST_USER_ID,
          { phone: '0933445566', current_password: 'nope-wrong-1' },
          '127.0.0.1',
          'c',
          { sessionId: CURRENT_SESSION }
        ),
        expectCode('INVALID_CURRENT_PASSWORD', 403)
      );
    });

    it('accepts fresh MFA instead of the password', async () => {
      const res = await meService.updateMe(
        TEST_USER_ID,
        { phone: '0933445566' },
        '127.0.0.1',
        'c',
        {
          sessionId: CURRENT_SESSION,
          authAssurance: 'MFA',
          mfaVerifiedAt: new Date(),
        }
      );
      assert.strictEqual(res.data.phone, '0933445566');
      assert.strictEqual(res.data.phone_verified, false);
    });

    it('clears verification, revokes other sessions, voids old codes and texts the new number', async () => {
      const res = await meService.updateMe(
        TEST_USER_ID,
        { phone: '+84933445566', current_password: CURRENT_PASSWORD },
        '127.0.0.1',
        'c',
        { sessionId: CURRENT_SESSION }
      );
      assert.strictEqual(res.data.phone, '0933445566', 'stored in normalised 0… form');
      assert.strictEqual(res.data.phone_verified, false);
      assert.strictEqual(res.data.other_sessions_revoked, 1);
      const user = mockPrisma.users.find((u) => u.id === TEST_USER_ID);
      assert.strictEqual(user.phone_verified_at, null);
      const byId = (id: string) => mockPrisma.sessions.find((x) => x.id === id);
      assert.strictEqual(byId(CURRENT_SESSION).status, 'ACTIVE');
      assert.strictEqual(byId('s-other-device').status, 'REVOKED');
      assert.strictEqual(byId('s-other-user').status, 'ACTIVE');
      assert.ok(mockPrisma.tokens.find((t) => t.id === 'vt-old-login').consumed_at);
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].recipient, '0933445566');
      assert.ok(mockPrisma.auditLogs.find((l) => l.action === 'PROFILE_PHONE_CHANGED'));
    });

    it('isolates profile OTPs from registration verification and keeps phone numbers out of audit records', async () => {
      const oldPhone = '0901234567';
      const nextPhone = '0933445566';
      const result = await meService.updateMe(
        TEST_USER_ID,
        { phone: nextPhone, current_password: CURRENT_PASSWORD },
        '127.0.0.1',
        'c'
      );
      assert.strictEqual(result.data.phone_verification_sent, true);
      const registrationToken = await mockPrisma.verificationToken.findFirst({
        where: { identifier: nextPhone, channel: 'phone', purpose: 'VERIFICATION' },
      });
      assert.ok(registrationToken === null, 'profile OTP must stay outside registration lookup');

      const otp = sentMessages[0].otp as string;
      await meService.verifyMyPhone(TEST_USER_ID, { otp }, '127.0.0.1', 'c');
      const audit = JSON.stringify(mockPrisma.auditLogs);
      assert.ok(!audit.includes(oldPhone));
      assert.ok(!audit.includes(nextPhone));
    });

    it('reports unsuccessful delivery after saving the new number and returns 503 on resend', async () => {
      const service = new MeService(mockPrisma as any, undefined, {
        sendVerification: async () => ({ success: false, messageId: 'test' }),
      });
      const result = await service.updateMe(
        TEST_USER_ID,
        { phone: '0933445566', current_password: CURRENT_PASSWORD },
        '127.0.0.1',
        'c'
      );
      assert.strictEqual(result.data.phone, '0933445566');
      assert.strictEqual(result.data.phone_verified, false);
      assert.strictEqual(result.data.phone_verification_sent, false);
      await assert.rejects(
        service.requestPhoneVerification(TEST_USER_ID, '127.0.0.1', 'c'),
        expectCode('SERVICE_UNAVAILABLE', 503)
      );
      assert.ok(
        mockPrisma.auditLogs.some(
          (entry) => entry.action === 'PROFILE_PHONE_VERIFICATION_REQUESTED'
        )
      );
    });

    it('the same number in +84 form is not a change and needs no password', async () => {
      const res = await meService.updateMe(
        TEST_USER_ID,
        { phone: '+84901234567', full_name: 'Tên Mới' },
        '127.0.0.1',
        'c',
        { sessionId: CURRENT_SESSION }
      );
      assert.strictEqual(res.data.phone, '0901234567');
      assert.strictEqual(res.data.phone_verified, true);
      assert.strictEqual(
        mockPrisma.sessions.find((x) => x.id === 's-other-device').status,
        'ACTIVE'
      );
    });

    it('rejects a number another user holds in the other format', async () => {
      await assert.rejects(
        meService.updateMe(
          TEST_USER_ID,
          { phone: '+84987654321', current_password: CURRENT_PASSWORD },
          '127.0.0.1',
          'c'
        ),
        expectCode('PHONE_ALREADY_EXISTS', 409)
      );
    });

    it('verifies the new number only with the OTP sent to it', async () => {
      await meService.updateMe(
        TEST_USER_ID,
        { phone: '0933445566', current_password: CURRENT_PASSWORD },
        '127.0.0.1',
        'c',
        { sessionId: CURRENT_SESSION }
      );
      const otp = sentMessages[0].otp as string;
      const wrong = otp === '111111' ? '222222' : '111111';
      await assert.rejects(
        meService.verifyMyPhone(TEST_USER_ID, { otp: wrong }, '127.0.0.1', 'c'),
        expectCode('INVALID_OTP', 400)
      );
      const res = await meService.verifyMyPhone(TEST_USER_ID, { otp }, '127.0.0.1', 'c');
      assert.strictEqual(res.data.phone_verified, true);
      const user = mockPrisma.users.find((u) => u.id === TEST_USER_ID);
      assert.ok(user.phone_verified_at instanceof Date);
      assert.ok(mockPrisma.auditLogs.find((l) => l.action === 'PROFILE_PHONE_VERIFIED'));
      await assert.rejects(
        meService.verifyMyPhone(TEST_USER_ID, { otp }, '127.0.0.1', 'c'),
        expectCode('PHONE_ALREADY_VERIFIED', 409)
      );
    });

    it('locks the current user before changing, resending, or claiming phone codes', async () => {
      await meService.updateMe(
        TEST_USER_ID,
        { phone: '0933445566', current_password: CURRENT_PASSWORD },
        '127.0.0.1',
        'c'
      );
      await meService.requestPhoneVerification(TEST_USER_ID, '127.0.0.1', 'c');
      await meService.verifyMyPhone(TEST_USER_ID, { otp: sentMessages[1].otp }, '127.0.0.1', 'c');

      assert.deepStrictEqual(mockPrisma.phoneMutationOrder, [
        'user-lock',
        'token-update',
        'user-lock',
        'token-update',
        'user-lock',
        'token-update',
      ]);
    });
    it('resends a code only for an unverified number and voids the previous one', async () => {
      await assert.rejects(
        meService.requestPhoneVerification(TEST_USER_ID, '127.0.0.1', 'c'),
        expectCode('PHONE_ALREADY_VERIFIED', 409)
      );
      await meService.updateMe(
        TEST_USER_ID,
        { phone: '0933445566', current_password: CURRENT_PASSWORD },
        '127.0.0.1',
        'c'
      );
      const firstOtp = sentMessages[0].otp as string;
      await meService.requestPhoneVerification(TEST_USER_ID, '127.0.0.1', 'c');
      assert.strictEqual(sentMessages.length, 2);
      const live = mockPrisma.tokens.filter(
        (t) => t.user_id === TEST_USER_ID && t.identifier === '0933445566' && !t.consumed_at
      );
      assert.strictEqual(live.length, 1);
      assert.strictEqual(
        live[0].otp,
        createHash('sha256').update(sentMessages[1].otp).digest('hex')
      );
      if (firstOtp !== sentMessages[1].otp) {
        await assert.rejects(
          meService.verifyMyPhone(TEST_USER_ID, { otp: firstOtp }, '127.0.0.1', 'c'),
          expectCode('INVALID_OTP', 400)
        );
      }
    });
  });

  it('normalises +84 numbers to the 0… form', () => {
    assert.strictEqual(normalizeVietnamesePhone('+84912345678'), '0912345678');
    assert.strictEqual(normalizeVietnamesePhone(' 0912345678 '), '0912345678');
  });

  it('Validates IANA timezones correctly', () => {
    assert.strictEqual(isValidIanaTimezone('Asia/Ho_Chi_Minh'), true);
    assert.strictEqual(isValidIanaTimezone('UTC'), true);
    assert.strictEqual(isValidIanaTimezone('America/New_York'), true);
    assert.strictEqual(isValidIanaTimezone('Invalid/Timezone'), false);
  });
});
