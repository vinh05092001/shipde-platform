-- FEAT-SRC-01 Slice A3: optimistic version for editing an order before shipment (D25).
-- Additive only: existing rows start at version 1 and keep no editor until their first edit.
ALTER TABLE "orders" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "updated_by" UUID,
ADD COLUMN "updated_at" TIMESTAMPTZ;

ALTER TABLE "orders" ADD CONSTRAINT "orders_version_positive" CHECK ("version" >= 1);
