-- FEAT-ADM-02 A2 D8: a row version that every UPDATE of an outbox event bumps, so an operator
-- command made against one state of a dead letter never applies to a later one. Additive with a
-- constant default (no row rewrite). The trigger sets the value itself: dispatcher, worker and
-- command code never write it, and an explicit value in an UPDATE is ignored.
ALTER TABLE "outbox_events" ADD COLUMN "version" BIGINT NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION outbox_events_bump_version() RETURNS trigger AS $$
BEGIN
    NEW.version := OLD.version + 1;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_outbox_events_bump_version ON "outbox_events";
CREATE TRIGGER trg_outbox_events_bump_version
BEFORE UPDATE ON "outbox_events"
FOR EACH ROW
EXECUTE FUNCTION outbox_events_bump_version();
