-- FEAT-SUP-01 A3: when a ticket was resolved, for the shop's 14-day reopen window. Additive only.
ALTER TABLE "support_requests" ADD COLUMN "resolved_at" TIMESTAMPTZ;
