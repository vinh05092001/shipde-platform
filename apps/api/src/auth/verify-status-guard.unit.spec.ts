import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService, CanonicalApiException } from './auth.service';
import type { RateLimitService } from './rate-limit.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MERCHANT_ID = '22222222-2222-4222-8222-222222222222';
const TOKEN_ID = '33333333-3333-4333-8333-333333333333';
const CORRELATION_ID = '44444444-4444-4444-8444-444444444444';

function buildFixture(currentStatus: string, channel: 'email' | 'phone') {
  const calls = {
    tokenConsumed: false,
    userUpdateData: null as Record<string, unknown> | null,
    auditLogged: false,
  };

  const tokenRecord = {
    id: TOKEN_ID,
    user_id: USER_ID,
    channel,
    purpose: 'VERIFICATION',
    token: 'raw-verify-token',
    otp: '123456',
    consumed_at: null,
    expires_at: new Date(Date.now() + 10 * 60 * 1000),
    user: {
      id: USER_ID,
      merchant_id: MERCHANT_ID,
      status: currentStatus,
    },
  };

  const tx = {
    user: {
      findUnique: async () => ({ id: USER_ID, status: currentStatus }),
      update: async (args: { data: Record<string, unknown> }) => {
        calls.userUpdateData = args.data;
        const nextStatus = typeof args.data.status === 'string' ? args.data.status : currentStatus;
        return {
          id: USER_ID,
          merchant_id: MERCHANT_ID,
          status: nextStatus,
        };
      },
    },
    verificationToken: {
      update: async () => {
        calls.tokenConsumed = true;
        return tokenRecord;
      },
    },
  };

  const prisma = {
    verificationToken: {
      findFirst: async () => tokenRecord,
      update: async () => tokenRecord,
    },
    auditLog: {
      create: async () => {
        calls.auditLogged = true;
      },
    },
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  } as unknown as PrismaService;

  const rateLimit = {
    checkOtpAttemptLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }),
    resetOtpAttempts: async () => undefined,
    recordOtpFailure: async () => 1,
  } as unknown as RateLimitService;

  return { service: new AuthService(prisma, rateLimit), calls };
}

describe('AuthService verification account status guard (FEAT-AUTH-01)', () => {
  it('verifyEmail promotes pending_verification to active', async () => {
    const { service, calls } = buildFixture('pending_verification', 'email');
    const res = await service.verifyEmail({ token: 'raw-verify-token' }, CORRELATION_ID);

    assert.equal(res.data.status, 'ACTIVE');
    assert.equal(calls.tokenConsumed, true);
    assert.equal(calls.userUpdateData?.status, 'active');
    assert.ok(calls.userUpdateData?.email_verified_at instanceof Date);
  });

  it('verifyEmail keeps active status untouched when verifying an additional channel', async () => {
    const { service, calls } = buildFixture('active', 'email');
    const res = await service.verifyEmail({ token: 'raw-verify-token' }, CORRELATION_ID);

    assert.equal(res.data.status, 'ACTIVE');
    assert.equal(calls.tokenConsumed, true);
    assert.equal(calls.userUpdateData?.status, undefined);
    assert.ok(calls.userUpdateData?.email_verified_at instanceof Date);
  });

  it('verifyEmail rejects suspended accounts with 403 AUTH_ACCOUNT_SUSPENDED without activating', async () => {
    const { service, calls } = buildFixture('suspended', 'email');
    let caught: unknown;
    try {
      await service.verifyEmail({ token: 'raw-verify-token' }, CORRELATION_ID);
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof CanonicalApiException);
    assert.equal(caught.getStatus(), 403);
    assert.equal(caught.code, 'AUTH_ACCOUNT_SUSPENDED');
    assert.equal(calls.tokenConsumed, false);
    assert.equal(calls.userUpdateData, null);
  });

  it('verifyEmail rejects disabled accounts with 403 AUTH_ACCOUNT_DISABLED without activating', async () => {
    const { service, calls } = buildFixture('disabled', 'email');
    let caught: unknown;
    try {
      await service.verifyEmail({ token: 'raw-verify-token' }, CORRELATION_ID);
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof CanonicalApiException);
    assert.equal(caught.getStatus(), 403);
    assert.equal(caught.code, 'AUTH_ACCOUNT_DISABLED');
    assert.equal(calls.tokenConsumed, false);
    assert.equal(calls.userUpdateData, null);
  });

  it('verifyPhone promotes pending_verification to active', async () => {
    const { service, calls } = buildFixture('pending_verification', 'phone');
    const res = await service.verifyPhone({ phone: '0901234567', otp: '123456' }, CORRELATION_ID);

    assert.equal(res.data.status, 'ACTIVE');
    assert.equal(calls.tokenConsumed, true);
    assert.equal(calls.userUpdateData?.status, 'active');
    assert.ok(calls.userUpdateData?.phone_verified_at instanceof Date);
  });

  it('verifyPhone keeps active status untouched when verifying an additional channel', async () => {
    const { service, calls } = buildFixture('active', 'phone');
    const res = await service.verifyPhone({ phone: '0901234567', otp: '123456' }, CORRELATION_ID);

    assert.equal(res.data.status, 'ACTIVE');
    assert.equal(calls.tokenConsumed, true);
    assert.equal(calls.userUpdateData?.status, undefined);
    assert.ok(calls.userUpdateData?.phone_verified_at instanceof Date);
  });

  it('verifyPhone rejects suspended accounts with 403 AUTH_ACCOUNT_SUSPENDED without activating', async () => {
    const { service, calls } = buildFixture('suspended', 'phone');
    let caught: unknown;
    try {
      await service.verifyPhone({ phone: '0901234567', otp: '123456' }, CORRELATION_ID);
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof CanonicalApiException);
    assert.equal(caught.getStatus(), 403);
    assert.equal(caught.code, 'AUTH_ACCOUNT_SUSPENDED');
    assert.equal(calls.tokenConsumed, false);
    assert.equal(calls.userUpdateData, null);
  });

  it('verifyPhone rejects disabled accounts with 403 AUTH_ACCOUNT_DISABLED without activating', async () => {
    const { service, calls } = buildFixture('disabled', 'phone');
    let caught: unknown;
    try {
      await service.verifyPhone({ phone: '0901234567', otp: '123456' }, CORRELATION_ID);
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof CanonicalApiException);
    assert.equal(caught.getStatus(), 403);
    assert.equal(caught.code, 'AUTH_ACCOUNT_DISABLED');
    assert.equal(calls.tokenConsumed, false);
    assert.equal(calls.userUpdateData, null);
  });
});
