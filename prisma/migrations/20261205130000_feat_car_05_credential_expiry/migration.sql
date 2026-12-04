-- FEAT-CAR-05 A2: declared credential expiry and one EVT-COM-09-02 incident per expired version.
-- Additive only. Existing versions declare no expiry and carry no incident.
-- AlterTable
ALTER TABLE "carrier_credential_versions" ADD COLUMN     "expires_at" TIMESTAMPTZ,
ADD COLUMN     "expiry_incident_id" UUID,
ADD COLUMN     "expiry_resolved_at" TIMESTAMPTZ;

-- CreateIndex
CREATE UNIQUE INDEX "carrier_credential_versions_expiry_incident_id_key" ON "carrier_credential_versions"("expiry_incident_id");

-- A resolution needs an incident (FEAT-CAR-05 D13).
ALTER TABLE "carrier_credential_versions" ADD CONSTRAINT "carrier_credential_versions_expiry_check"
  CHECK ("expiry_resolved_at" IS NULL OR "expiry_incident_id" IS NOT NULL);

-- The sweep selects current versions past their declared expiry across tenants (D12).
CREATE INDEX "carrier_credential_versions_expires_at_idx" ON "carrier_credential_versions"("expires_at") WHERE ("status" = 'CURRENT' AND "expiry_incident_id" IS NULL);
