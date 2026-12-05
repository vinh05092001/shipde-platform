-- FEAT-CLM-01 A2: a claim's deadline names the approved policy version and the recorded trigger
-- event it was computed from. Additive only: existing claims keep their deadline_at and NULLs.
ALTER TABLE "claims"
    ADD COLUMN "deadline_policy_version_id" UUID,
    ADD COLUMN "deadline_trigger_event" VARCHAR(32),
    ADD COLUMN "deadline_trigger_at" TIMESTAMPTZ;

-- NO ACTION: a version a claim counts from is never deleted on its own; a shop deletion removes
-- both rows in one statement.
ALTER TABLE "claims" ADD CONSTRAINT "claims_deadline_policy_version_id_fkey" FOREIGN KEY ("deadline_policy_version_id") REFERENCES "claim_policy_versions"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- D12: the three are set together or not at all, and the event is in the closed set (NULL-safe).
ALTER TABLE "claims" ADD CONSTRAINT "claims_deadline_source_check" CHECK (
    ("deadline_policy_version_id" IS NULL AND "deadline_trigger_event" IS NULL AND "deadline_trigger_at" IS NULL)
    OR ("deadline_policy_version_id" IS NOT NULL AND "deadline_trigger_at" IS NOT NULL
        AND "deadline_trigger_event" IS NOT NULL
        AND "deadline_trigger_event" IN ('PICKED_UP', 'DELIVERED', 'RETURN_RECEIVED', 'STATEMENT_RECEIVED'))
);

CREATE INDEX "claims_deadline_policy_version_id_idx" ON "claims"("deadline_policy_version_id");
