CREATE TABLE billing_plans (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE billing_plan_prices (
  id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES billing_plans(id) ON UPDATE CASCADE,
  term_months INTEGER NOT NULL CHECK (term_months IN (1,3,6,12)),
  net_vnd INTEGER NOT NULL CHECK (net_vnd BETWEEN 1 AND 1952257860),
  vat_treatment TEXT NOT NULL CHECK (vat_treatment IN ('VAT8','VAT10','KCT')),
  effective_from TIMESTAMPTZ NOT NULL, effective_to TIMESTAMPTZ,
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  UNIQUE (plan_id, term_months, effective_from)
);
CREATE TABLE shop_subscriptions (
  merchant_id UUID PRIMARY KEY REFERENCES merchants(id) ON UPDATE CASCADE,
  plan_id TEXT NOT NULL REFERENCES billing_plans(id) ON UPDATE CASCADE,
  period_start TIMESTAMPTZ NOT NULL, period_end TIMESTAMPTZ NOT NULL CHECK (period_end > period_start),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','GRACE','EXPIRED'))
);
CREATE INDEX shop_subscriptions_status_period_end_idx ON shop_subscriptions(status,period_end);
CREATE TABLE billing_payment_intents (
  id UUID PRIMARY KEY, merchant_id UUID NOT NULL REFERENCES merchants(id) ON UPDATE CASCADE,
  price_id TEXT NOT NULL REFERENCES billing_plan_prices(id) ON UPDATE CASCADE,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd > 0), payment_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','EXPIRED','MISMATCH')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TIMESTAMPTZ NOT NULL, paid_at TIMESTAMPTZ,
  period_start TIMESTAMPTZ, period_end TIMESTAMPTZ,
  CHECK (status <> 'PAID' OR (paid_at IS NOT NULL AND period_start IS NOT NULL AND period_end IS NOT NULL AND period_end > period_start))
);
CREATE INDEX billing_payment_intents_merchant_id_created_at_idx ON billing_payment_intents(merchant_id,created_at);
CREATE INDEX billing_payment_intents_status_expires_at_idx ON billing_payment_intents(status,expires_at);
CREATE TABLE billing_bank_transactions (
  sepay_id TEXT PRIMARY KEY, amount_vnd BIGINT NOT NULL CHECK (amount_vnd BETWEEN 1 AND 9007199254740991),
  content TEXT NOT NULL, code TEXT, reference TEXT, received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  intent_id UUID REFERENCES billing_payment_intents(id) ON UPDATE CASCADE ON DELETE SET NULL,
  settled BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX billing_bank_transactions_settled_received_at_idx ON billing_bank_transactions(settled,received_at);

-- Example names and prices. Operator replaces these seed offers before accepting payments.
INSERT INTO billing_plans VALUES ('basic','Cơ bản (giá mẫu)'), ('plus','Nâng cao (giá mẫu)');
INSERT INTO billing_plan_prices (id,plan_id,term_months,net_vnd,vat_treatment,effective_from,effective_to)
SELECT concat(p.id,'-',m,'-',v.tax), p.id, m, m * p.monthly, v.tax, v.starts, v.ends
FROM (VALUES ('basic',100000),('plus',200000)) AS p(id,monthly)
CROSS JOIN unnest(ARRAY[1,3,6,12]) AS m
CROSS JOIN (VALUES
  ('VAT8','2026-01-01 00:00+07'::timestamptz,'2027-01-01 00:00+07'::timestamptz),
  ('VAT10','2027-01-01 00:00+07'::timestamptz,NULL)
) AS v(tax,starts,ends);
