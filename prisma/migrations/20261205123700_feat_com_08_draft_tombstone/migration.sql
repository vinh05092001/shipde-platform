-- FEAT-COM-08 D8: a discarded draft refuses saves sent before the discard for the draft lifetime.
ALTER TABLE "form_drafts" ADD COLUMN "discarded_until" TIMESTAMPTZ;
