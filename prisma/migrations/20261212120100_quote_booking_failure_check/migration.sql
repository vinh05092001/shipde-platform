BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE "shipment_create_commands"
    DROP CONSTRAINT "shipment_create_commands_failure_check",
    ADD CONSTRAINT "shipment_create_commands_failure_check" CHECK (
        ("status" = 'CREATE_FAILED' AND "failure_code" IS NOT NULL AND "failure_code" IN (
            'CARRIER_REJECTED', 'CARRIER_AUTH_REQUIRED', 'CARRIER_UNSUPPORTED', 'CARRIER_UNAVAILABLE',
            'CONFIRMED_NOT_CREATED', 'QUOTE_EXPIRED', 'QUOTE_ROUTE_UNSUPPORTED'
        )) OR ("status" <> 'CREATE_FAILED' AND "failure_code" IS NULL)
    ) NOT VALID;

COMMIT;
