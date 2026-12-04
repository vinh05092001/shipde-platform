-- FEAT-RET-04 A1: direct evidence captured for a return. Each row links one stored original
-- (COM-06 attachment) to the return with the waybill, actor, server time and SHA-256 fixed by the
-- server at capture. Rows are append-only: an UPDATE is refused; deletes follow the merchant or
-- return only. The attachment FK is NO ACTION (checked at statement end), so an attachment that
-- holds evidence cannot be deleted on its own, while a merchant delete still cascades through both.
CREATE TABLE "return_direct_evidence" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "return_record_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "waybill" VARCHAR(128) NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "server_captured_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checksum_sha256" CHAR(64) NOT NULL,
    "file_size" BIGINT NOT NULL,
    "mime_type" VARCHAR(32) NOT NULL,

    CONSTRAINT "return_direct_evidence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "return_direct_evidence_merchant_id_fkey" FOREIGN KEY ("merchant_id")
        REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "return_direct_evidence_return_record_id_fkey" FOREIGN KEY ("return_record_id")
        REFERENCES "return_records"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "return_direct_evidence_attachment_id_fkey" FOREIGN KEY ("attachment_id")
        REFERENCES "attachments"("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "return_direct_evidence_waybill_check" CHECK ("waybill" <> ''),
    CONSTRAINT "return_direct_evidence_checksum_check" CHECK ("checksum_sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "return_direct_evidence_file_size_check" CHECK ("file_size" > 0),
    CONSTRAINT "return_direct_evidence_mime_type_check" CHECK ("mime_type" IN ('image/png'))
);

CREATE UNIQUE INDEX "return_direct_evidence_attachment_id_key"
    ON "return_direct_evidence" ("attachment_id");
CREATE INDEX "return_direct_evidence_merchant_id_return_record_id_idx"
    ON "return_direct_evidence" ("merchant_id", "return_record_id");

CREATE OR REPLACE FUNCTION return_direct_evidence_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'return_direct_evidence is append-only'
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "return_direct_evidence_immutable"
BEFORE UPDATE ON "return_direct_evidence"
FOR EACH ROW EXECUTE FUNCTION return_direct_evidence_immutable();
