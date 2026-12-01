import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  ALL_NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_MATRIX_RULES,
  buildDeliveryRetryOutboxKey,
  buildNotificationOutboxKey,
  buildNotificationResolutionOutboxKey,
  buildProviderSubmissionId,
  evaluateRecipientSchedule,
  maskNotificationEmail,
  validateNotificationEnvelope,
} from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { resolveNotificationDeliveryConfig, validateConfig } from '@shipde/config';

describe('FEAT-COM-09 Slice A — Notification Contracts & Rules Unit Suite', () => {
  const MERCHANT_ID = '11111111-1111-4111-8111-111111111111';

  it('TEST-COM-09-01: validates all 14 matrix event contracts & rejects unknown/missing fields', () => {
    assert.equal(ALL_NOTIFICATION_EVENT_TYPES.length, 14);
    for (const eventType of ALL_NOTIFICATION_EVENT_TYPES) {
      const env = buildFixtureNotificationEnvelope(eventType, { merchantId: MERCHANT_ID });
      const res = validateNotificationEnvelope(env);
      assert.equal(res.valid, true, `Expected ${eventType} fixture to be valid: ${res.error}`);
      assert.ok(res.sourceFingerprint, `Expected sourceFingerprint for ${eventType}`);
      assert.ok(res.groupKey, `Expected groupKey for ${eventType}`);

      // Verify matrix metadata exists for every event
      const rule = NOTIFICATION_MATRIX_RULES[eventType];
      assert.ok(rule, `Missing matrix rule for ${eventType}`);
      assert.ok(rule.defaultChannels.includes('in_app'));
    }

    // Reject unknown field in payload (D6 dead-letter rule)
    const badExtra = buildFixtureNotificationEnvelope('EVT-COM-09-01', {
      merchantId: MERCHANT_ID,
    });
    (badExtra.payload as any).injected_unknown = true;
    const badExtraRes = validateNotificationEnvelope(badExtra);
    assert.equal(badExtraRes.valid, false);

    // Reject wrong type (non-integer VND in EVT-COM-09-12)
    const badFloat = buildFixtureNotificationEnvelope('EVT-COM-09-12', {
      merchantId: MERCHANT_ID,
    });
    (badFloat.payload as any).difference_vnd = 12.5;
    assert.equal(validateNotificationEnvelope(badFloat).valid, false);
  });

  it('TEST-COM-09-04 & 05: outbox transport keys separate active, resolution, recurring incidents, and versions', () => {
    const activeKey1 = buildNotificationOutboxKey({
      merchantId: MERCHANT_ID,
      eventType: 'EVT-COM-09-02',
      sourceFingerprint: 'ca-1:expiring:inc-1',
    });
    const resolveKey1 = buildNotificationResolutionOutboxKey({
      merchantId: MERCHANT_ID,
      eventType: 'EVT-COM-09-02',
      targetGroupKey: 'ca-1:expiring:inc-1',
      resolutionId: 'res-1',
    });
    const activeKey2 = buildNotificationOutboxKey({
      merchantId: MERCHANT_ID,
      eventType: 'EVT-COM-09-02',
      sourceFingerprint: 'ca-1:expiring:inc-2',
    });
    assert.notEqual(activeKey1, resolveKey1);
    assert.notEqual(activeKey1, activeKey2);

    // Recurring daily digest windows & revisions produce distinct keys
    const digestDay1 = buildNotificationOutboxKey({
      merchantId: MERCHANT_ID,
      eventType: 'EVT-COM-09-10',
      sourceFingerprint: 'all',
      digestWindow: '2026-11-28',
      queueRevision: 1,
    });
    const digestDay2 = buildNotificationOutboxKey({
      merchantId: MERCHANT_ID,
      eventType: 'EVT-COM-09-10',
      sourceFingerprint: 'all',
      digestWindow: '2026-11-29',
      queueRevision: 1,
    });
    assert.notEqual(digestDay1, digestDay2);

    // Distinct order input revisions produce distinct group keys (AC-COM-09-05)
    const rev1 = validateNotificationEnvelope(
      buildFixtureNotificationEnvelope('EVT-COM-09-03', {
        merchantId: MERCHANT_ID,
        sourceId: 'ord-1',
        inputRevision: 1,
      })
    );
    const rev2 = validateNotificationEnvelope(
      buildFixtureNotificationEnvelope('EVT-COM-09-03', {
        merchantId: MERCHANT_ID,
        sourceId: 'ord-1',
        inputRevision: 2,
      })
    );
    assert.notEqual(rev1.groupKey, rev2.groupKey);
  });

  it('TEST-COM-09-10 & 13: provider submission id format, email masking, and config validation', () => {
    assert.equal(buildProviderSubmissionId('notif-123', 1), 'com09-email:notif-123:1');
    assert.equal(maskNotificationEmail('owner@shipde.vn'), 'ow***@shipde.vn');
    assert.equal(maskNotificationEmail(null), null);

    const cfg = validateConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5433/shipde_dev',
      S3_ACCESS_KEY: 'test-access-key',
      S3_SECRET_KEY: 'test-secret-key',
      NOTIFICATION_EMAIL_PROVIDER_MODE: 'unconfigured',
      NOTIFICATION_EMAIL_LOOKUP_SUPPORTED: 'false',
      NOTIFICATION_EMAIL_MAX_ATTEMPTS: '3',
    });
    const resolved = resolveNotificationDeliveryConfig(cfg);
    // An empty FRONTEND_URL must stop startup, not fall back to a default CORS origin
    for (const FRONTEND_URL of ['', '  ']) {
      assert.throws(
        () =>
          validateConfig({
            NODE_ENV: 'test',
            DATABASE_URL: 'postgresql://postgres:postgres@localhost:5433/shipde_dev',
            S3_ACCESS_KEY: 'test-access-key',
            S3_SECRET_KEY: 'test-secret-key',
            FRONTEND_URL,
          }),
        /FRONTEND_URL \(cannot be empty\)/
      );
    }
    assert.equal(resolved.emailProviderMode, 'unconfigured');
    assert.equal(resolved.emailLookupSupported, false);
    assert.equal(resolved.emailMaxAttempts, 3);
    assert.equal(resolved.listMaxLimit, 100);
  });

  it('TEST-COM-09-10 & 11: retry backoff, escalation and claim reminder steps come from validated configuration', () => {
    const env = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5433/shipde_dev',
      S3_ACCESS_KEY: 'test-access-key',
      S3_SECRET_KEY: 'test-secret-key',
    };
    const configured = resolveNotificationDeliveryConfig(
      validateConfig({
        ...env,
        NOTIFICATION_EMAIL_BACKOFF_MS: '200, 400',
        NOTIFICATION_ESCALATION_HOURS: '2,8',
        NOTIFICATION_CLAIM_REMINDER_HOURS: '72,12',
      })
    );
    assert.deepEqual(configured.emailBackoffMs, [200, 400]);
    assert.deepEqual(configured.escalationHours, [2, 8]);
    assert.deepEqual(configured.claimReminderHours, [72, 12]);

    for (const name of [
      'NOTIFICATION_EMAIL_BACKOFF_MS',
      'NOTIFICATION_ESCALATION_HOURS',
      'NOTIFICATION_CLAIM_REMINDER_HOURS',
    ]) {
      for (const bad of ['0', '-1', '1.5', '4,,8', '4,x', '999999999']) {
        assert.throws(
          () => validateConfig({ ...env, [name]: bad }),
          (err: Error) => err.message.includes(name),
          `${name}=${bad} must be rejected`
        );
      }
    }
  });

  it('TEST-COM-09-11: evaluateRecipientSchedule observes recipient IANA timezone and configured tiers', () => {
    // 2026-11-28T23:30:00Z is 2026-11-29 06:30 in Asia/Ho_Chi_Minh (UTC+7), before 08:00 digest hour
    const instant = new Date('2026-11-28T23:30:00Z');
    const vn = evaluateRecipientSchedule({
      timezone: 'Asia/Ho_Chi_Minh',
      now: instant,
      digestHourLocal: 8,
      escalationHours: [4, 12, 24],
      claimReminderHours: [48, 24, 6],
      eventAgeHours: 14,
      hoursUntilDeadline: 20,
    });
    assert.equal(vn.localDate, '2026-11-29');
    assert.equal(vn.localHour, 6);
    assert.equal(vn.digestDue, false);
    assert.equal(vn.escalationTier, 2);
    assert.equal(vn.claimReminderTier, 2);

    const utc = evaluateRecipientSchedule({
      timezone: 'UTC',
      now: instant,
      digestHourLocal: 8,
      escalationHours: [4, 12, 24],
      claimReminderHours: [48, 24, 6],
    });
    assert.equal(utc.localDate, '2026-11-28');
    assert.equal(utc.localHour, 23);
    assert.equal(utc.digestDue, true);

    assert.ok(
      buildDeliveryRetryOutboxKey({
        merchantId: MERCHANT_ID,
        deliveryId: 'del-1',
        attempt: 3,
      }).includes('delivery-retry:del-1:3')
    );
  });
});
