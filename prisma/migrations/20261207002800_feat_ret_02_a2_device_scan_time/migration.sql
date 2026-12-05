-- FEAT-RET-02 Slice A2: the device time of an offline return scan, kept beside the server time.
ALTER TABLE "return_records"
    ADD COLUMN "device_scanned_at" TIMESTAMPTZ,
    -- Only a received record carries a device scan time; received_at stays the time of record.
    ADD CONSTRAINT "return_records_device_scanned_at_check" CHECK (
        "device_scanned_at" IS NULL OR "received_at" IS NOT NULL
    );
