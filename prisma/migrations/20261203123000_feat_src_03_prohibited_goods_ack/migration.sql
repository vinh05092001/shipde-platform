-- FEAT-SRC-03 Slice A2: who acknowledged the prohibited-goods declaration of a manual order, and when.
-- Additive only: both columns are nullable, so ingested and Pancake rows are unchanged.
ALTER TABLE "orders" ADD COLUMN "prohibited_goods_ack_by" UUID,
ADD COLUMN "prohibited_goods_ack_at" TIMESTAMPTZ;

-- An acknowledgement always names both the user and the time.
ALTER TABLE "orders" ADD CONSTRAINT "orders_prohibited_goods_ack_pair" CHECK (
  ("prohibited_goods_ack_by" IS NULL AND "prohibited_goods_ack_at" IS NULL)
  OR ("prohibited_goods_ack_by" IS NOT NULL AND "prohibited_goods_ack_at" IS NOT NULL)
);
