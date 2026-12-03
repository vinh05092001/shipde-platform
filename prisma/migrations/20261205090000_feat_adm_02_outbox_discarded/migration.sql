-- FEAT-ADM-02 A2: operators discard dead-lettered outbox events (D8). Additive; no row changes.
ALTER TYPE "OutboxStatusEnum" ADD VALUE 'DISCARDED';
