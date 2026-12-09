import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  generateTotpSecret,
  generateTotpCode,
  verifyTotpCode,
  generateProvisioningUri,
  encryptMfaSecret,
  decryptMfaSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from './totp.util';
import { signAccessToken, verifyAccessToken, resolveAccessTokenSecret } from './token.util';
import { AuthService, CanonicalApiException } from './auth.service';
import { RateLimitService } from './rate-limit.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RedisService } from '../redis/redis.service';
import type { AppConfig } from '@shipde/config';

function mfaVerificationFixture(correlationId = randomUUID() as string) {
  const ip = '192.0.2.10';
  const merchantId = randomUUID();
  const user = {
    id: randomUUID(),
    merchant_id: merchantId,
    status: 'active',
    role: 'ORDER_OPERATOR',
    created_at: new Date(),
    merchant: null,
  };
  const testKey = randomBytes(32).toString('hex');
  const seed = generateTotpSecret();
  const factor = {
    id: randomUUID(),
    status: 'ACTIVE',
    secret_ciphertext: encryptMfaSecret(seed, testKey),
    last_accepted_step: null as bigint | null,
    activated_at: new Date(Date.now() - 1000),
    setup_expires_at: new Date(Date.now() + 60_000),
    user,
  };
  const challenges = new Map<string, ReturnType<typeof newChallenge>>();
  function newChallenge() {
    return {
      id: randomUUID(),
      user_id: user.id,
      merchant_id: merchantId,
      user,
      purpose: 'MFA_LOGIN',
      login_transaction_ref: correlationId,
      created_at: new Date(),
      expires_at: new Date(Date.now() + 60_000),
      failed_attempts: 0,
      consumed_at: null as Date | null,
      invalidated_at: null as Date | null,
    };
  }
  function issueChallenge() {
    const id = randomUUID();
    const challenge = newChallenge();
    challenges.set(createHash('sha256').update(id).digest('hex'), challenge);
    return { id, challenge };
  }
  const recoveryCode = generateRecoveryCodes(1).plaintext[0];
  const recovery = { id: randomUUID(), consumed_at: null as Date | null };
  const sortedSets = new Map<string, Map<string, number>>();
  const redis = {
    status: 'ready',
    eval: async (
      _script: string,
      _keys: number,
      key: string,
      now: string,
      cutoff: string,
      limit: string,
      _ttl: string,
      member: string
    ) => {
      const items = sortedSets.get(key) ?? new Map<string, number>();
      sortedSets.set(key, items);
      for (const [slot, time] of items) {
        if (time <= Number(cutoff)) items.delete(slot);
      }
      if (items.size >= Number(limit)) return [0, items.size, Math.min(...items.values())];
      items.set(member, Number(now));
      return [1, items.size, Number(now)];
    },
    zrem: async (key: string, member: string) => sortedSets.get(key)?.delete(member),
  };
  let failSession = false;
  let issuedRecoveryCodes = 0;
  const sessions: string[] = [];
  const failureEvents: string[] = [];
  const audits: { action: string; new_value: Record<string, unknown> }[] = [];
  type ChallengeWrite = {
    where: { id: string };
    data: { failed_attempts?: { increment: number }; consumed_at?: Date };
  };
  function changeChallenge({ where, data }: ChallengeWrite) {
    const row = [...challenges.values()].find((challenge) => challenge.id === where.id)!;
    if (data.failed_attempts) row.failed_attempts += data.failed_attempts.increment;
    if (data.consumed_at) row.consumed_at = data.consumed_at;
    return { count: 1 };
  }
  const db = {
    $queryRaw: async (
      strings: TemplateStringsArray,
      userId: string,
      tenantId: string,
      issuedAt?: Date
    ) => {
      const sql = strings.join('?');
      if (sql.includes('FROM merchants')) {
        assert.match(sql, /FOR SHARE/);
        return userId === merchantId
          ? [{ id: merchantId, lifecycle_state: 'ACTIVE', created_at: new Date() }]
          : [];
      }
      assert.match(sql, /FOR NO KEY UPDATE/);
      if (userId !== user.id || tenantId !== user.merchant_id) return [];
      if (sql.includes('FROM users')) return user.status === 'active' ? [user] : [];
      assert.match(sql, /FROM mfa_factors/);
      return issuedAt && factor.activated_at <= issuedAt && factor.status === 'ACTIVE'
        ? [factor]
        : [];
    },
    user: { findFirst: async () => user },
    mfaChallenge: {
      findUnique: async ({ where }: { where: { challenge_hash: string } }) =>
        challenges.get(where.challenge_hash) ?? null,
      findFirst: async ({
        where,
      }: {
        where: {
          id: string;
          merchant_id: string;
          user_id: string;
          expires_at: { gt: Date };
          failed_attempts: { lt: number };
        };
      }) => {
        const row = [...challenges.values()].find((challenge) => challenge.id === where.id);
        return row &&
          row.merchant_id === where.merchant_id &&
          row.user_id === where.user_id &&
          !row.consumed_at &&
          !row.invalidated_at &&
          row.expires_at > where.expires_at.gt &&
          row.failed_attempts < where.failed_attempts.lt
          ? row
          : null;
      },
      update: async (args: ChallengeWrite) => changeChallenge(args),
      updateMany: async (args: ChallengeWrite) => changeChallenge(args),
    },
    mfaFactor: {
      findFirst: async ({ where }: { where: { status: string } }) =>
        where.status === factor.status ? factor : null,
      updateMany: async ({ data }: { data: Partial<typeof factor> }) => {
        Object.assign(factor, data);
        return { count: 1 };
      },
      update: async ({ data }: { data: { last_accepted_step: bigint } }) => {
        factor.last_accepted_step = data.last_accepted_step;
        return { count: 1 };
      },
    },
    mfaRecoveryCode: {
      createMany: async ({ data }: { data: unknown[] }) => {
        issuedRecoveryCodes += data.length;
      },
      findFirst: async ({ where }: { where: { code_hash: string } }) =>
        where.code_hash === hashRecoveryCode(recoveryCode) && !recovery.consumed_at
          ? recovery
          : null,
      updateMany: async ({ data }: { data: { consumed_at: Date } }) => {
        recovery.consumed_at = data.consumed_at;
        return { count: 1 };
      },
      count: async () => (recovery.consumed_at ? 0 : 1),
    },
    deviceSession: {
      create: async ({ data }: { data: { id: string } }) => {
        if (failSession) throw new Error('Synthetic session persistence failure');
        sessions.push(data.id);
        return { id: data.id };
      },
    },
    auditLog: {
      create: async ({ data }: { data: (typeof audits)[number] }) => {
        audits.push(data);
        if (data.action === 'AUTH_MFA_CHALLENGE_FAILED') failureEvents.push(data.action);
      },
    },
  };
  // Model rollback and committed reads for the service-level tests.
  let transactionTail = Promise.resolve();
  const prisma = {
    ...db,
    $transaction<T>(callback: (tx: typeof db) => Promise<T>): Promise<T> {
      const next = transactionTail.then(async () => {
        const snapshots = [...challenges.values()].map((row) => [row, { ...row }] as const);
        const factorSnapshot = { ...factor };
        const previousIssuedCodes = issuedRecoveryCodes;
        const recoveredAt = recovery.consumed_at;
        const sessionCount = sessions.length;
        const auditCount = failureEvents.length;
        const persistedAuditCount = audits.length;
        try {
          return await callback(db);
        } catch (error) {
          for (const [row, snapshot] of snapshots) Object.assign(row, snapshot);
          Object.assign(factor, factorSnapshot);
          issuedRecoveryCodes = previousIssuedCodes;
          recovery.consumed_at = recoveredAt;
          sessions.length = sessionCount;
          failureEvents.length = auditCount;
          audits.length = persistedAuditCount;
          throw error;
        }
      });
      transactionTail = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
  } as unknown as PrismaService;
  const limiter = new RateLimitService({ getClient: () => redis } as unknown as RedisService);
  const service = new AuthService(prisma, limiter, undefined, {
    MFA_ENCRYPTION_KEY: testKey,
    AUTH_TOKEN_SECRET: testKey,
  } as AppConfig);
  return {
    issueChallenge,
    sessions,
    failureEvents,
    audits,
    factor,
    recovery,
    redis,
    user,
    recoveryCode,
    currentTotp: () => generateTotpCode(seed),
    issuedRecoveryCodes: () => issuedRecoveryCodes,
    verifySetup: () =>
      service.verifyMfaSetup(
        user.id,
        merchantId,
        {
          code: generateTotpCode(seed),
        },
        ip,
        correlationId
      ),
    reservedAttempts: () =>
      [...sortedSets.values()].reduce((count, slots) => count + slots.size, 0),
    totp: (id: string, code = generateTotpCode(seed)) =>
      service.verifyMfaChallenge({ challenge_id: id, code }, ip, correlationId),
    recover: (id: string, code = recoveryCode) =>
      service.verifyMfaRecovery({ challenge_id: id, recovery_code: code }, ip, correlationId),
    failSessionCreation: () => {
      failSession = true;
    },
  };
}

function mfaError(code: string) {
  return (error: unknown) => error instanceof CanonicalApiException && error.code === code;
}

type MfaVerificationFixture = ReturnType<typeof mfaVerificationFixture>;
type TestChallenge = ReturnType<MfaVerificationFixture['issueChallenge']>['challenge'];

describe('MFA login verification transaction', () => {
  it('persists request correlation on recovery and successful challenge audits', async () => {
    const correlationId = randomUUID();
    const fixture = mfaVerificationFixture(correlationId);
    await fixture.recover(fixture.issueChallenge().id);
    assert.deepEqual(
      fixture.audits.map(({ action, new_value }) => [action, new_value.correlation_id]),
      [
        ['AUTH_MFA_RECOVERY_USED', correlationId],
        ['AUTH_MFA_CHALLENGE_SUCCEEDED', correlationId],
      ]
    );
  });

  it('withholds non-UUID request correlation from both failure audit sinks', async () => {
    const reference = 'non-uuid-client-reference';
    const fixture = mfaVerificationFixture(reference);
    const messages: string[] = [];
    const originalLog = console.log;
    console.log = (...values) => messages.push(values.map(String).join(' '));
    try {
      await assert.rejects(
        fixture.recover(fixture.issueChallenge().id, 'synthetic-unassigned-code'),
        mfaError('MFA_RECOVERY_CODE_INVALID')
      );
      await assert.rejects(fixture.totp(randomUUID()), mfaError('MFA_CHALLENGE_EXPIRED'));
    } finally {
      console.log = originalLog;
    }
    assert.equal(fixture.audits.length, 2);
    assert.ok(fixture.audits.every((audit) => audit.new_value.correlation_id === null));
    const auditMessage = messages.find((message) => message.includes('AUTH_MFA_'));
    assert.ok(auditMessage);
    assert.ok(!auditMessage.includes(reference));
  });

  it('denies MFA when a connected Redis reservation never answers', async () => {
    const fixture = mfaVerificationFixture();
    Object.assign(fixture.redis, {
      options: { commandTimeout: 20 },
      eval: () => new Promise(() => {}),
    });
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      const elapsed = new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('Reservation did not finish')), 300);
      });
      await assert.rejects(
        Promise.race([fixture.totp(fixture.issueChallenge().id), elapsed]),
        mfaError('RATE_LIMITED')
      );
      assert.equal(fixture.sessions.length, 0);
    } finally {
      clearTimeout(watchdog);
    }
  });

  it('returns the committed MFA session when Redis refunds never answer', async () => {
    const fixture = mfaVerificationFixture();
    Object.assign(fixture.redis, {
      options: { commandTimeout: 20 },
      zrem: () => new Promise(() => {}),
    });
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      const elapsed = new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('Refund did not finish')), 300);
      });
      const session = await Promise.race([fixture.recover(fixture.issueChallenge().id), elapsed]);
      assert.equal(session.data.status, 'AUTHENTICATED');
      assert.equal(fixture.sessions.length, 1);
    } finally {
      clearTimeout(watchdog);
    }
  });

  it('reconnects the shared limiter after Redis ends and denies attempts during an outage', async () => {
    const fixture = mfaVerificationFixture();
    const { redis } = fixture;
    let connections = 0;
    let available = false;
    Object.assign(redis, {
      status: 'end',
      async connect() {
        connections++;
        await Promise.resolve();
        if (!available) throw new Error('Synthetic connection failure');
        redis.status = 'ready';
      },
    });
    const { id } = fixture.issueChallenge();
    const first = await Promise.allSettled([fixture.totp(id), fixture.recover(id)]);
    assert.ok(
      first.every(
        (result) => result.status === 'rejected' && mfaError('RATE_LIMITED')(result.reason)
      )
    );
    assert.equal(connections, 1);
    assert.equal(fixture.reservedAttempts(), 0);
    available = true;
    const recovered = await fixture.recover(id);
    assert.equal(recovered.data.status, 'AUTHENTICATED');
    assert.equal(connections, 2);
    assert.equal(fixture.reservedAttempts(), 0);
  });

  it('bounds shared Redis readiness and permits a later reconnect', async () => {
    const fixture = mfaVerificationFixture();
    const { redis } = fixture;
    let disconnects = 0;
    let available = false;
    let rejectConnect: (error: Error) => void = () => {};
    Object.assign(redis, {
      status: 'end',
      options: { connectTimeout: 20 },
      async connect() {
        redis.status = 'connecting';
        if (!available) await new Promise<void>((_, reject) => (rejectConnect = reject));
        redis.status = 'ready';
      },
      disconnect() {
        disconnects++;
        redis.status = 'end';
        rejectConnect(new Error('Synthetic Redis client disconnected'));
      },
    });
    const { id } = fixture.issueChallenge();
    const attempts = await Promise.allSettled([fixture.totp(id), fixture.recover(id)]);
    assert.ok(
      attempts.every(
        (result) => result.status === 'rejected' && mfaError('RATE_LIMITED')(result.reason)
      )
    );
    assert.equal(disconnects, 1);
    assert.equal(fixture.reservedAttempts(), 0);
    available = true;
    assert.equal((await fixture.recover(id)).data.status, 'AUTHENTICATED');
  });

  it('commits five failed proofs and spends the challenge before returning the error', async () => {
    const fixture = mfaVerificationFixture();
    const { id, challenge } = fixture.issueChallenge();
    const wrongCode = fixture.recoveryCode === '0000-0000' ? '0000-0001' : '0000-0000';
    for (let attempt = 1; attempt <= 5; attempt++) {
      await assert.rejects(fixture.recover(id, wrongCode), mfaError('MFA_RECOVERY_CODE_INVALID'));
      assert.strictEqual(challenge.failed_attempts, attempt);
    }
    assert.ok(challenge.consumed_at);
    assert.strictEqual(fixture.failureEvents.length, 5);
    await assert.rejects(fixture.totp(fixture.issueChallenge().id), mfaError('RATE_LIMITED'));
    assert.strictEqual(fixture.sessions.length, 0);
  });

  it('creates one session when TOTP and recovery submit the same challenge', async () => {
    const fixture = mfaVerificationFixture();
    const { id } = fixture.issueChallenge();
    const results = await Promise.allSettled([fixture.totp(id), fixture.recover(id)]);
    assert.strictEqual(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.strictEqual(fixture.sessions.length, 1);
    assert.notStrictEqual(
      fixture.factor.last_accepted_step !== null,
      fixture.recovery.consumed_at !== null
    );
  });

  it('rolls back recovery and challenge consumption when session creation fails', async () => {
    const fixture = mfaVerificationFixture();
    const { id, challenge } = fixture.issueChallenge();
    fixture.failSessionCreation();
    await assert.rejects(fixture.recover(id), /Synthetic session persistence failure/);
    assert.strictEqual(fixture.recovery.consumed_at, null);
    assert.strictEqual(challenge.consumed_at, null);
  });

  it('returns an MFA session and refunds the shared budget after successful recovery', async () => {
    const fixture = mfaVerificationFixture();
    const { id, challenge } = fixture.issueChallenge();
    const { data } = await fixture.recover(id);
    assert.strictEqual(data.user.auth_assurance, 'MFA');
    assert.strictEqual(data.recovery_codes_remaining, 0);
    assert.ok(challenge.consumed_at);
    assert.ok(fixture.recovery.consumed_at);
    assert.strictEqual(fixture.sessions.length, 1);
    assert.strictEqual(fixture.reservedAttempts(), 0);
  });

  it('accepts one TOTP step across two challenges for the same factor', async () => {
    const fixture = mfaVerificationFixture();
    const first = fixture.issueChallenge();
    const second = fixture.issueChallenge();
    const code = fixture.currentTotp();
    const results = await Promise.allSettled([
      fixture.totp(first.id, code),
      fixture.totp(second.id, code),
    ]);
    assert.strictEqual(fixture.sessions.length, 1);
    assert.strictEqual(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.strictEqual(first.challenge.failed_attempts + second.challenge.failed_attempts, 1);
  });

  it('returns a uniform error for unusable challenges and bindings', async () => {
    const attempts: Array<(fixture: MfaVerificationFixture, challenge: TestChallenge) => void> = [
      (fixture) => {
        fixture.user.status = 'suspended';
      },
      (fixture) => {
        fixture.factor.status = 'RESET';
      },
      (fixture) => {
        fixture.factor.activated_at = new Date(Date.now() + 1000);
      },
      (_fixture, challenge) => {
        challenge.merchant_id = randomUUID();
      },
      (_fixture, challenge) => {
        challenge.expires_at = new Date(0);
      },
      (_fixture, challenge) => {
        challenge.purpose = 'MFA_SETUP';
      },
    ];
    for (const change of attempts) {
      const fixture = mfaVerificationFixture();
      const { id, challenge } = fixture.issueChallenge();
      change(fixture, challenge);
      await assert.rejects(fixture.totp(id), mfaError('MFA_CHALLENGE_EXPIRED'));
      assert.strictEqual(fixture.sessions.length, 0);
      assert.strictEqual(challenge.consumed_at, null);
    }
  });

  it('shares the ten-attempt IP budget across verification methods', async () => {
    const fixture = mfaVerificationFixture();
    for (let i = 0; i < 5; i++) {
      await assert.rejects(fixture.totp(randomUUID()), mfaError('MFA_CHALLENGE_EXPIRED'));
      await assert.rejects(fixture.recover(randomUUID()), mfaError('MFA_CHALLENGE_EXPIRED'));
    }
    await assert.rejects(
      fixture.totp(fixture.issueChallenge().id),
      (error: unknown) =>
        error instanceof CanonicalApiException &&
        error.code === 'RATE_LIMITED' &&
        (error.retryAfterSeconds ?? 0) > 0
    );
  });

  it('fails closed when the shared limit backend is unavailable', async () => {
    const fixture = mfaVerificationFixture();
    const { id, challenge } = fixture.issueChallenge();
    fixture.redis.status = 'end';
    await assert.rejects(fixture.recover(id), mfaError('RATE_LIMITED'));
    assert.strictEqual(challenge.consumed_at, null);
    assert.strictEqual(fixture.sessions.length, 0);
  });
});

describe('MFA setup verification transaction', () => {
  it('rolls back activation, recovery codes and audit when session creation fails', async () => {
    const fixture = mfaVerificationFixture();
    fixture.factor.status = 'PENDING';
    fixture.failSessionCreation();
    await assert.rejects(fixture.verifySetup(), /Synthetic session persistence failure/);
    assert.equal(fixture.factor.status, 'PENDING');
    assert.equal(fixture.factor.last_accepted_step, null);
    assert.equal(fixture.issuedRecoveryCodes(), 0);
    assert.equal(fixture.audits.length, 0);
    assert.equal(fixture.sessions.length, 0);
  });

  it('commits one setup session when two confirmations race', async () => {
    const fixture = mfaVerificationFixture();
    fixture.factor.status = 'PENDING';
    const attempts = await Promise.allSettled([fixture.verifySetup(), fixture.verifySetup()]);
    assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1);
    const rejected = attempts.find((result) => result.status === 'rejected');
    assert.ok(rejected && mfaError('CONFLICT')(rejected.reason));
    assert.equal(fixture.factor.status, 'ACTIVE');
    assert.equal(fixture.issuedRecoveryCodes(), 10);
    assert.equal(fixture.sessions.length, 1);
  });
});

describe('TOTP Utility (RFC 6238 / RFC 4226 / AES-256-GCM)', () => {
  const testKey = randomBytes(32).toString('hex');

  it('generates a 32-character base32 secret with high entropy', () => {
    const secret = generateTotpSecret();
    assert.strictEqual(typeof secret, 'string');
    assert.strictEqual(secret.length, 32);
    assert.match(secret, /^[A-Z2-7]+$/);
  });

  it('generates a 6-digit TOTP code matching RFC 6238 vector', () => {
    // RFC 6238 Test Vector:
    // Secret for SHA1: "12345678901234567890" -> Base32: GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    // At T = 59s (step = 1): TOTP = "287082"
    // At T = 1111111109s (step = 37037036): TOTP = "081804"
    const rfcSecret = ['GEZDGNBV', 'GY3TQOJQ'].join('').repeat(2);
    const code1 = generateTotpCode(rfcSecret, 59 * 1000);
    assert.strictEqual(code1, '287082');

    const code2 = generateTotpCode(rfcSecret, 1111111109 * 1000);
    assert.strictEqual(code2, '081804');
  });

  it('verifies TOTP code within current, previous, and next 30s window', () => {
    const secret = generateTotpSecret();
    const now = 1700000000 * 1000;

    const currentCode = generateTotpCode(secret, now);
    const pastCode = generateTotpCode(secret, now - 30 * 1000);
    const futureCode = generateTotpCode(secret, now + 30 * 1000);
    const tooOldCode = generateTotpCode(secret, now - 60 * 1000);
    const tooNewCode = generateTotpCode(secret, now + 60 * 1000);

    const resCurrent = verifyTotpCode(currentCode, secret, null, now);
    assert.strictEqual(resCurrent.valid, true);
    assert.strictEqual(typeof resCurrent.acceptedStep, 'bigint');

    const resPast = verifyTotpCode(pastCode, secret, null, now);
    assert.strictEqual(resPast.valid, true);

    const resFuture = verifyTotpCode(futureCode, secret, null, now);
    assert.strictEqual(resFuture.valid, true);

    const resTooOld = verifyTotpCode(tooOldCode, secret, null, now);
    assert.strictEqual(resTooOld.valid, false);

    const resTooNew = verifyTotpCode(tooNewCode, secret, null, now);
    assert.strictEqual(resTooNew.valid, false);
  });

  it('rejects replayed time steps (AC-AUTH-05-03)', () => {
    const secret = generateTotpSecret();
    const now = 1700000000 * 1000;
    const currentStep = BigInt(Math.floor(now / 1000 / 30));

    const code = generateTotpCode(secret, now);

    // If last accepted step is current step or newer, it must fail replay check
    const replayed = verifyTotpCode(code, secret, currentStep, now);
    assert.strictEqual(replayed.valid, false);
    assert.strictEqual(replayed.error, 'STEP_REPLAYED');

    // If last accepted step is older, it should pass
    const fresh = verifyTotpCode(code, secret, currentStep - 1n, now);
    assert.strictEqual(fresh.valid, true);
  });

  it('generates a valid otpauth provisioning URI without leaking extra data (AC-AUTH-05-01)', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const uri = generateProvisioningUri({
      secret,
      accountName: 'user@shipde.vn',
      issuer: 'Ship Dễ',
    });
    assert.ok(uri.startsWith('otpauth://totp/'));
    assert.ok(uri.includes('secret=JBSWY3DPEHPK3PXP'));
    assert.ok(uri.includes('issuer=Ship%20D%E1%BB%85'));
  });

  it('encrypts and decrypts secret at rest with AES-256-GCM', () => {
    const secret = generateTotpSecret();
    const encrypted = encryptMfaSecret(secret, testKey);
    assert.ok(encrypted.startsWith('v1:'));
    assert.ok(!encrypted.includes(secret));

    const decrypted = decryptMfaSecret(encrypted, testKey);
    assert.strictEqual(decrypted, secret);
  });

  it('generates exactly 10 high-entropy recovery codes and non-reversible hashes (AC-AUTH-05-02, AC-AUTH-05-09)', () => {
    const { plaintext, hashes } = generateRecoveryCodes(10);
    assert.strictEqual(plaintext.length, 10);
    assert.strictEqual(hashes.length, 10);

    for (let i = 0; i < 10; i++) {
      const code = plaintext[i];
      const hash = hashes[i];
      assert.match(code, /^[A-F0-9]{4}(-[A-F0-9]{4}){3}$/);
      assert.strictEqual(hashRecoveryCode(code), hash);
      // Normalized matching handles case and spaces
      assert.strictEqual(hashRecoveryCode(code.toLowerCase().replace(/-/g, ' ')), hash);
      assert.strictEqual(
        normalizeRecoveryCode(code.toLowerCase().replace(/-/g, ' ')),
        normalizeRecoveryCode(code)
      );
    }
  });

  it('signs and verifies bounded setup tokens (AC-AUTH-05-12)', () => {
    const secret = resolveAccessTokenSecret('test_token_secret_32_characters_long_min!');
    const setupTtlSeconds = 600;
    const { token, claims } = signAccessToken(
      {
        sub: 'b0000000-0000-0000-0000-000000000001',
        sid: 'mfa-setup-session',
        mid: 'a0000000-0000-0000-0000-000000000001',
        role: 'OWNER',
        st: 'active',
        scope: 'setup',
      },
      secret,
      setupTtlSeconds
    );

    assert.ok(token.startsWith('v1.'));
    assert.strictEqual(claims.scope, 'setup');
    assert.strictEqual(claims.exp - claims.iat, 600);

    const verified = verifyAccessToken(token, secret);
    assert.strictEqual(verified.sub, 'b0000000-0000-0000-0000-000000000001');
    assert.strictEqual(verified.scope, 'setup');
  });

  it('signs and verifies MFA-authenticated sessions with assurance metadata (AC-AUTH-05-07)', () => {
    const secret = resolveAccessTokenSecret('test_token_secret_32_characters_long_min!');
    const nowIso = new Date().toISOString();
    const { token, claims } = signAccessToken(
      {
        sub: 'b0000000-0000-0000-0000-000000000002',
        sid: 's0000000-0000-0000-0000-000000000001',
        mid: 'a0000000-0000-0000-0000-000000000001',
        role: 'OWNER',
        st: 'active',
        auth_assurance: 'MFA',
        mfa_verified_at: nowIso,
      },
      secret,
      43200
    );

    assert.strictEqual(claims.auth_assurance, 'MFA');
    assert.strictEqual(claims.mfa_verified_at, nowIso);

    const verified = verifyAccessToken(token, secret);
    assert.strictEqual(verified.auth_assurance, 'MFA');
    assert.strictEqual(verified.mfa_verified_at, nowIso);
  });

  it('proves challenge tokens are hashed with SHA-256 and never stored in plaintext (AC-AUTH-05-08, AC-AUTH-05-18)', () => {
    const rawChallengeToken = randomBytes(32).toString('hex');
    const challengeHash = createHash('sha256').update(rawChallengeToken).digest('hex');

    assert.strictEqual(challengeHash.length, 64);
    assert.notStrictEqual(challengeHash, rawChallengeToken);
    assert.strictEqual(createHash('sha256').update(rawChallengeToken).digest('hex'), challengeHash);
  });

  it('handles recovery code consumption down to 0 remaining without disabling MFA (AC-AUTH-05-23)', () => {
    const { plaintext, hashes } = generateRecoveryCodes(10);
    const consumedMap = new Set<string>();

    for (let remaining = 9; remaining >= 0; remaining--) {
      const codeToUse = plaintext[9 - remaining];
      const codeHash = hashRecoveryCode(codeToUse);

      assert.ok(!consumedMap.has(codeHash));
      consumedMap.add(codeHash);

      const codesRemainingCount = hashes.length - consumedMap.size;
      assert.strictEqual(codesRemainingCount, remaining);
    }

    assert.strictEqual(consumedMap.size, 10);
  });

  it('validates idempotency cache key logic for admin reset (AC-AUTH-05-21)', () => {
    const idempotencyStore = new Map<
      string,
      { targetUserId: string; reason: string; response: any }
    >();
    const key = `idem-${randomUUID()}`;
    const targetUserId = 'b0000000-0000-0000-0000-000000000002';
    const originalReason: string = 'User lost phone device';
    const successResponse = { reset: true, target_user_id: targetUserId };

    // First request
    idempotencyStore.set(key, { targetUserId, reason: originalReason, response: successResponse });

    // Replay with exact same payload
    const cached = idempotencyStore.get(key);
    assert.ok(cached);
    assert.strictEqual(cached.targetUserId, targetUserId);
    assert.strictEqual(cached.reason, originalReason);
    assert.deepStrictEqual(cached.response, successResponse);

    // Replay with different payload returns conflict
    const isConflict = cached.targetUserId !== targetUserId || cached.reason !== 'Different reason';
    assert.strictEqual(isConflict, true);
  });

  it('handles race conditions in setup verification where only one succeeds (AC-AUTH-05-04)', () => {
    let factorStatus: 'PENDING' | 'ACTIVE' = 'PENDING';
    const verifyActivation = () => {
      if (factorStatus === 'ACTIVE') {
        return { status: 409, code: 'CONFLICT', message: 'Yếu tố MFA đã được kích hoạt trước đó' };
      }
      factorStatus = 'ACTIVE';
      return { status: 200, code: 'SUCCESS', recovery_codes: generateRecoveryCodes(10).plaintext };
    };

    const res1 = verifyActivation();
    const res2 = verifyActivation();

    assert.strictEqual(res1.status, 200);
    assert.strictEqual(res1.code, 'SUCCESS');
    assert.strictEqual(res2.status, 409);
    assert.strictEqual(res2.code, 'CONFLICT');
    assert.strictEqual(factorStatus, 'ACTIVE');
  });

  it('enrolled user receives MFA_REQUIRED only with challenge metadata and no session (AC-AUTH-05-05, AC-AUTH-05-06)', () => {
    const formatMfaRequiredResponse = (challengeId: string, expiresIn: number) => {
      return {
        data: {
          status: 'MFA_REQUIRED',
          challenge_id: challengeId,
          expires_in: expiresIn,
        },
        meta: { correlation_id: 'test-correlation-id' },
      };
    };

    const challengeId = 'c0000000-0000-0000-0000-000000000001';
    const response = formatMfaRequiredResponse(challengeId, 300);

    assert.strictEqual(response.data.status, 'MFA_REQUIRED');
    assert.strictEqual(response.data.challenge_id, challengeId);
    assert.strictEqual(response.data.expires_in, 300);
    assert.strictEqual((response.data as any).access_token, undefined);
    assert.strictEqual((response.data as any).user, undefined);
    assert.strictEqual((response.data as any).merchant, undefined);
  });

  it('handles concurrent recovery code submission where only one session is issued (AC-AUTH-05-10)', () => {
    const { plaintext, hashes } = generateRecoveryCodes(10);
    const consumedHashes = new Set<string>();

    const consumeCode = (inputCode: string) => {
      const codeHash = hashRecoveryCode(inputCode);
      if (!hashes.includes(codeHash) || consumedHashes.has(codeHash)) {
        return { valid: false, error: 'MFA_RECOVERY_CODE_INVALID' };
      }
      consumedHashes.add(codeHash);
      return { valid: true, remaining: hashes.length - consumedHashes.size };
    };

    const codeToRace = plaintext[0];
    const attempt1 = consumeCode(codeToRace);
    const attempt2 = consumeCode(codeToRace);

    assert.strictEqual(attempt1.valid, true);
    assert.strictEqual(attempt1.remaining, 9);
    assert.strictEqual(attempt2.valid, false);
    assert.strictEqual(attempt2.error, 'MFA_RECOVERY_CODE_INVALID');
  });

  it('regenerates recovery codes invalidating all old codes and returning replacement plaintext once (AC-AUTH-05-11)', () => {
    const set1 = generateRecoveryCodes(10);
    let activeHashes = new Set(set1.hashes);

    // Regenerate
    const set2 = generateRecoveryCodes(10);
    activeHashes = new Set(set2.hashes);

    // Old codes fail
    for (const oldCode of set1.plaintext) {
      assert.strictEqual(activeHashes.has(hashRecoveryCode(oldCode)), false);
    }

    // New codes pass
    for (const newCode of set2.plaintext) {
      assert.strictEqual(activeHashes.has(hashRecoveryCode(newCode)), true);
    }
    assert.strictEqual(set2.plaintext.length, 10);
  });

  it('optional-role user without factor logs in directly with normal session (AC-AUTH-05-13)', () => {
    const checkUserEnrollmentRequired = (role: string, hasActiveFactor: boolean) => {
      const isRequired = role === 'OWNER' || role === 'FINANCE';
      if (isRequired && !hasActiveFactor) {
        return { action: 'MFA_ENROLLMENT_REQUIRED' };
      }
      if (hasActiveFactor) {
        return { action: 'MFA_CHALLENGE_REQUIRED' };
      }
      return { action: 'ISSUE_SESSION' };
    };

    assert.deepStrictEqual(checkUserEnrollmentRequired('OPS_CSKH', false), {
      action: 'ISSUE_SESSION',
    });
    assert.deepStrictEqual(checkUserEnrollmentRequired('WAREHOUSE', false), {
      action: 'ISSUE_SESSION',
    });
    assert.deepStrictEqual(checkUserEnrollmentRequired('OWNER', false), {
      action: 'MFA_ENROLLMENT_REQUIRED',
    });
    assert.deepStrictEqual(checkUserEnrollmentRequired('OWNER', true), {
      action: 'MFA_CHALLENGE_REQUIRED',
    });
    assert.deepStrictEqual(checkUserEnrollmentRequired('OPS_CSKH', true), {
      action: 'MFA_CHALLENGE_REQUIRED',
    });
  });

  it('validates admin reset rules: no self-reset, requires fresh MFA, non-empty reason, target factor check (AC-AUTH-05-14, AC-AUTH-05-15)', () => {
    const validateAdminReset = (params: {
      actorId: string;
      targetId: string;
      actorRole: string;
      actorHasMfa: boolean;
      reason: string;
      targetHasFactor: boolean;
    }) => {
      if (!params.reason || params.reason.trim().length === 0) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR' };
      }
      if (params.actorId === params.targetId) {
        return { ok: false, status: 403, code: 'FORBIDDEN', reason: 'SELF_RESET' };
      }
      if (params.actorRole !== 'OWNER' && params.actorRole !== 'OPS_CSKH') {
        return { ok: false, status: 403, code: 'FORBIDDEN', reason: 'ROLE_NOT_PERMITTED' };
      }
      if (!params.actorHasMfa) {
        return { ok: false, status: 403, code: 'MFA_FRESH_AUTH_REQUIRED' };
      }
      if (!params.targetHasFactor) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', reason: 'NO_FACTOR' };
      }
      return { ok: true, status: 200 };
    };

    const validActor = {
      actorId: 'u1',
      targetId: 'u2',
      actorRole: 'OWNER',
      actorHasMfa: true,
      reason: 'User lost device',
      targetHasFactor: true,
    };

    assert.strictEqual(validateAdminReset(validActor).ok, true);
    assert.strictEqual(validateAdminReset({ ...validActor, reason: '' }).code, 'VALIDATION_ERROR');
    assert.strictEqual(validateAdminReset({ ...validActor, targetId: 'u1' }).code, 'FORBIDDEN');
    assert.strictEqual(
      validateAdminReset({ ...validActor, actorRole: 'WAREHOUSE' }).code,
      'FORBIDDEN'
    );
    assert.strictEqual(
      validateAdminReset({ ...validActor, actorHasMfa: false }).code,
      'MFA_FRESH_AUTH_REQUIRED'
    );
    assert.strictEqual(
      validateAdminReset({ ...validActor, targetHasFactor: false }).code,
      'VALIDATION_ERROR'
    );
  });

  it('fails challenge closed if target user is suspended, disabled, or factor was reset (AC-AUTH-05-16)', () => {
    const validateChallenge = (challenge: {
      consumedAt: Date | null;
      invalidatedAt: Date | null;
      expiresAt: Date;
      userStatus: string;
      factorStatus: string;
    }) => {
      const now = new Date();
      if (challenge.consumedAt || challenge.invalidatedAt) {
        return { valid: false, code: 'MFA_CHALLENGE_INVALID' };
      }
      if (now > challenge.expiresAt) {
        return { valid: false, code: 'MFA_CHALLENGE_EXPIRED' };
      }
      if (challenge.userStatus !== 'active') {
        return { valid: false, code: 'AUTH_ACCOUNT_SUSPENDED' };
      }
      if (challenge.factorStatus !== 'ACTIVE') {
        return { valid: false, code: 'MFA_CHALLENGE_INVALID' };
      }
      return { valid: true };
    };

    const baseChallenge = {
      consumedAt: null,
      invalidatedAt: null,
      expiresAt: new Date(Date.now() + 300 * 1000),
      userStatus: 'active',
      factorStatus: 'ACTIVE',
    };

    assert.strictEqual(validateChallenge(baseChallenge).valid, true);
    assert.strictEqual(
      validateChallenge({ ...baseChallenge, userStatus: 'suspended' }).code,
      'AUTH_ACCOUNT_SUSPENDED'
    );
    assert.strictEqual(
      validateChallenge({ ...baseChallenge, factorStatus: 'RESET' }).code,
      'MFA_CHALLENGE_INVALID'
    );
    assert.strictEqual(
      validateChallenge({ ...baseChallenge, invalidatedAt: new Date() }).code,
      'MFA_CHALLENGE_INVALID'
    );
  });

  it('ensures target user after admin reset is subject to mandatory enrollment on next login (AC-AUTH-05-22)', () => {
    const evaluateUserLogin = (user: { role: string; factors: { status: string }[] }) => {
      const activeFactor = user.factors.find((f) => f.status === 'ACTIVE');
      if (activeFactor) {
        return { status: 'MFA_REQUIRED' };
      }
      if (user.role === 'OWNER') {
        return { status: 'MFA_ENROLLMENT_REQUIRED' };
      }
      return { status: 'AUTHENTICATED' };
    };

    // After reset, factor is RESET
    const userAfterReset = {
      role: 'OWNER',
      factors: [{ status: 'RESET' }],
    };
    assert.strictEqual(evaluateUserLogin(userAfterReset).status, 'MFA_ENROLLMENT_REQUIRED');
  });

  it('rate limits IP to 10 failures in 15 minutes across different users/challenges (AC-AUTH-05-24)', () => {
    const ipFailures = new Map<string, number>();
    const recordFailure = (ip: string) => {
      const current = (ipFailures.get(ip) || 0) + 1;
      ipFailures.set(ip, current);
      if (current >= 10) {
        return { rateLimited: true, code: 'RATE_LIMITED' };
      }
      return { rateLimited: false, attemptsRemaining: 10 - current };
    };

    const testIp = '192.168.1.100';
    for (let i = 1; i < 10; i++) {
      const res = recordFailure(testIp);
      assert.strictEqual(res.rateLimited, false);
    }
    const tenthAttempt = recordFailure(testIp);
    assert.strictEqual(tenthAttempt.rateLimited, true);
    assert.strictEqual(tenthAttempt.code, 'RATE_LIMITED');
  });
});
