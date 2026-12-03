-- FEAT-ADM-02 A2 D8: attempts carried over by operator requeues, so the operator-facing count
-- (prior_attempts + attempts) only grows. Additive with a constant default; no row rewrite.
ALTER TABLE "outbox_events" ADD COLUMN "prior_attempts" INTEGER NOT NULL DEFAULT 0;
