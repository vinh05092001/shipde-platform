CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS shipments_merchant_id_created_at_id_idx
    ON shipments (merchant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS shipments_order_id_idx ON shipments (order_id);
CREATE INDEX IF NOT EXISTS orders_merchant_id_recipient_phone_idx
    ON orders (merchant_id, recipient_phone);

CREATE INDEX IF NOT EXISTS orders_search_trgm_idx
    ON orders USING gin (recipient_name gin_trgm_ops, order_code gin_trgm_ops, recipient_phone gin_trgm_ops);
CREATE INDEX IF NOT EXISTS shipments_search_trgm_idx
    ON shipments USING gin (tracking_code gin_trgm_ops, order_code gin_trgm_ops);
