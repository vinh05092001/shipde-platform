BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE "shipment_create_commands"
    VALIDATE CONSTRAINT "shipment_create_commands_failure_check";

COMMIT;
