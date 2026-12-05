BEGIN;

ALTER TABLE "saved_list_views" DROP CONSTRAINT "saved_list_views_values_check";

ALTER TABLE "saved_list_views" ADD CONSTRAINT "saved_list_views_values_check" CHECK (
  "list_key" IN ('warehouses', 'branches', 'users')
  AND char_length("name") BETWEEN 1 AND 80
  AND btrim("name") <> ''
  AND jsonb_typeof("query") = 'object'
  AND jsonb_typeof("columns") = 'array'
);

COMMIT;
