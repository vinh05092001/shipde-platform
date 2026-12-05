-- FEAT-EXC-04 A2: manual checklist progress and close of redelivery requests. Additive columns; the
-- status and shape CHECKs are replaced to admit the closed checklist.
ALTER TABLE "exception_redelivery_requests"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "checklist_done" VARCHAR(32)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(32)[],
  ADD COLUMN "carrier_reference" VARCHAR(64),
  ADD COLUMN "closed_at" TIMESTAMPTZ,
  ADD COLUMN "closed_by" UUID;

-- These lists match RedeliveryStatus in apps/api/src/exception-redelivery/redelivery-rules.ts and
-- MANUAL_CHECKLIST codes there. CHECKLIST_DONE is not open, so closing frees the open-request index.
ALTER TABLE "exception_redelivery_requests" DROP CONSTRAINT "exception_redelivery_requests_status_check";
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_status_check"
  CHECK ("status" IN ('PENDING_DISPATCH', 'CHECKLIST_OPEN', 'CHECKLIST_DONE'));
-- A carrier command has no refusal, no ticked step and no reference; a checklist names the refusal.
ALTER TABLE "exception_redelivery_requests" DROP CONSTRAINT "exception_redelivery_requests_path_shape_check";
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_path_shape_check"
  CHECK (("path" = 'CARRIER_COMMAND' AND "status" = 'PENDING_DISPATCH' AND "capability_outcome" IS NULL
      AND cardinality("checklist_done") = 0 AND "carrier_reference" IS NULL)
    OR ("path" = 'MANUAL_CHECKLIST' AND "status" IN ('CHECKLIST_OPEN', 'CHECKLIST_DONE')
      AND "capability_outcome" IS NOT NULL));
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_checklist_check"
  CHECK ("checklist_done" <@ ARRAY['CONTACT_CARRIER', 'CONFIRM_RECIPIENT', 'RECORD_CARRIER_REFERENCE',
    'MONITOR_NEXT_ATTEMPT']::VARCHAR(32)[] AND "version" >= 1);
-- A closed checklist names when and by whom; an open request names neither.
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_closed_check"
  CHECK (("status" = 'CHECKLIST_DONE') = ("closed_at" IS NOT NULL AND "closed_by" IS NOT NULL)
    AND ("closed_at" IS NULL) = ("closed_by" IS NULL));
