-- FEAT-ADR-01 Slice A2: canonical codes of a confirmed address, stored next to the typed text.
-- The reference label names an immutable address_reference_versions row, so stored codes keep
-- meaning the same units after another version is activated (AC-ADR-01-10).
ALTER TABLE "orders"
    ADD COLUMN "recipient_address_reference" VARCHAR(64),
    ADD COLUMN "recipient_province_code" VARCHAR(8),
    ADD COLUMN "recipient_district_code" VARCHAR(8),
    ADD COLUMN "recipient_ward_code" VARCHAR(8),
    -- A province code and its version come together; lower levels need both.
    ADD CONSTRAINT "orders_recipient_canonical_check" CHECK (
        ("recipient_address_reference" IS NULL) = ("recipient_province_code" IS NULL)
        AND ("recipient_province_code" IS NOT NULL
             OR ("recipient_district_code" IS NULL AND "recipient_ward_code" IS NULL))
    ),
    ADD CONSTRAINT "orders_recipient_canonical_format_check" CHECK (
        ("recipient_address_reference" IS NULL OR "recipient_address_reference" <> '')
        AND ("recipient_province_code" IS NULL OR "recipient_province_code" ~ '^[0-9]{2,5}$')
        AND ("recipient_district_code" IS NULL OR "recipient_district_code" ~ '^[0-9]{2,5}$')
        AND ("recipient_ward_code" IS NULL OR "recipient_ward_code" ~ '^[0-9]{2,5}$')
    );

ALTER TABLE "warehouses"
    ADD COLUMN "address_reference" VARCHAR(64),
    ADD COLUMN "province_code" VARCHAR(8),
    ADD COLUMN "district_code" VARCHAR(8),
    ADD COLUMN "ward_code" VARCHAR(8),
    ADD CONSTRAINT "warehouses_canonical_check" CHECK (
        ("address_reference" IS NULL) = ("province_code" IS NULL)
        AND ("province_code" IS NOT NULL OR ("district_code" IS NULL AND "ward_code" IS NULL))
    ),
    ADD CONSTRAINT "warehouses_canonical_format_check" CHECK (
        ("address_reference" IS NULL OR "address_reference" <> '')
        AND ("province_code" IS NULL OR "province_code" ~ '^[0-9]{2,5}$')
        AND ("district_code" IS NULL OR "district_code" ~ '^[0-9]{2,5}$')
        AND ("ward_code" IS NULL OR "ward_code" ~ '^[0-9]{2,5}$')
    );
