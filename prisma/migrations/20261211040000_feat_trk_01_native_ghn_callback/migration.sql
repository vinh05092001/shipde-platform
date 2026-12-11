-- Native GHN callbacks carry a bearer header, not a provider signature or signing timestamp.
ALTER TABLE "carrier_webhook_events" ALTER COLUMN "signed_at" DROP NOT NULL;
