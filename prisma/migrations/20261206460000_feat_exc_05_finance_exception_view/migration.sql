-- FEAT-EXC-05 D8: the RBAC matrix gives Finance "Track/view exceptions" as a view. Only the FINANCE
-- system template role (is_system, platform-wide, code FINANCE) gains shipment:track_exceptions here;
-- startup reconciliation would add it too, this makes it present as soon as the schema is migrated.
-- Shop roles are custom roles: holding the earlier template's permissions does not prove template
-- origin (an owner may build the same set and leave this view out on purpose), so none is widened.
-- One statement, so it applies atomically; ON CONFLICT makes a re-run grant and audit nothing.
WITH finance_roles AS (
  SELECT r.id
    FROM roles r
   WHERE r.is_system = true
     AND r.merchant_id IS NULL
     AND r.code = 'FINANCE'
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
SELECT gen_random_uuid(), NULL, NULL, 'ROLE_PERMISSIONS_BACKFILLED', 'Role', g.role_id::text,
       '{"added": ["shipment:track_exceptions"]}'::jsonb,
       'FEAT-EXC-05 D8: Finance views exceptions (RBAC matrix)', now()
  FROM granted g;
