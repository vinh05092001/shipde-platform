-- FEAT-COM-08 D8: a discarded draft refuses saves sent before the discard for the draft lifetime.
ALTER TABLE "form_drafts" ADD COLUMN "discarded_until" TIMESTAMPTZ;
-- FEAT-COM-08 D8: the form instance that wrote the live draft, so a create discards its own saves.
ALTER TABLE "form_drafts" ADD COLUMN "writer" UUID;
-- FEAT-COM-08 D8: the create whose transaction wrote this tombstone (null: a DELETE or a purge).
ALTER TABLE "form_drafts" ADD COLUMN "discarded_by_create" UUID;
