-- FEAT-EXC-05 D8: the RBAC matrix gives Finance "Track/view exceptions" as a view. The FINANCE
-- system template now holds shipment:track_exceptions and is reconciled at startup, but a shop
-- role created from the earlier template keeps its own role_permissions rows. Grant the view once
-- to every shop role that holds the whole earlier template, and audit each grant on its shop.
-- One statement, so it applies atomically; ON CONFLICT makes a re-run grant and audit nothing.
WITH template(code) AS (
  VALUES
    ('support:request_read'),
    ('support:request_create'),
    ('iam:shop_view'),
    ('iam:carrier_catalog:read'),
    ('order:view'),
    ('reconciliation:view_contract_rates'),
    ('reconciliation:approve_rate_policy'),
    ('reconciliation:import_settlement_bank'),
    ('reconciliation:run_review_audit'),
    ('reconciliation:allocate_bank_receipt'),
    ('claim:verify_submit'),
    ('audit:view')
),
finance_roles AS (
  SELECT r.id, r.merchant_id
    FROM roles r
    JOIN role_permissions rp ON rp.role_id = r.id
    JOIN permissions p ON p.id = rp.permission_id
    JOIN template t ON t.code = p.code
   WHERE r.is_system = false
     AND r.merchant_id IS NOT NULL
   GROUP BY r.id, r.merchant_id
  HAVING count(DISTINCT p.code) = (SELECT count(*) FROM template)
),
granted AS (
  INSERT INTO role_permissions (id, role_id, permission_id, created_at)
  SELECT gen_random_uuid(), f.id, p.id, now()
    FROM finance_roles f
    JOIN permissions p ON p.code = 'shipment:track_exceptions'
  ON CONFLICT (role_id, permission_id) DO NOTHING
  RETURNING role_id
)
INSERT INTO audit_logs (id, merchant_id, user_id, action, entity_type, entity_id, new_value, reason, created_at)
SELECT gen_random_uuid(), f.merchant_id, NULL, 'ROLE_PERMISSIONS_BACKFILLED', 'Role', g.role_id::text,
       '{"added": ["shipment:track_exceptions"]}'::jsonb,
       'FEAT-EXC-05 D8: Finance views exceptions (RBAC matrix)', now()
  FROM granted g
  JOIN finance_roles f ON f.id = g.role_id;
