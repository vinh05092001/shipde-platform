-- FEAT-AUTH-05: a shopless PLATFORM_ADMIN enrolls and verifies MFA, so factors and
-- login challenges may carry no shop. Shop users keep their merchant_id.
ALTER TABLE "mfa_factors" ALTER COLUMN "merchant_id" DROP NOT NULL;
ALTER TABLE "mfa_challenges" ALTER COLUMN "merchant_id" DROP NOT NULL;

-- Admin routes now require an MFA-level session. Revoke the platform-admin sessions
-- that were opened with a password only, so none of them outlives this release.
UPDATE "device_sessions" AS s
SET "status" = 'REVOKED',
    "is_revoked" = true,
    "revoked_at" = NOW(),
    "revoked_by" = 'system:feat-auth-05-admin-mfa'
FROM "users" AS u
WHERE s."user_id" = u."id"
  AND u."role" = 'PLATFORM_ADMIN'
  AND s."status" = 'ACTIVE'
  AND s."auth_assurance" <> 'MFA';
