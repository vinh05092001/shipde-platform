ALTER TABLE carrier_accounts ADD COLUMN credential_mode varchar(32) NOT NULL DEFAULT 'SHOP_TOKEN'
  CHECK (credential_mode = 'SHOP_TOKEN' OR (credential_mode = 'PLATFORM_PARTNER' AND carrier_code = 'GHN' AND external_account_ref IS NOT NULL));
CREATE UNIQUE INDEX ghn_partner_active_store ON carrier_accounts(environment, external_account_ref)
  WHERE credential_mode = 'PLATFORM_PARTNER' AND status <> 'REVOKED';
CREATE TABLE ghn_sms_cooldowns (digest text PRIMARY KEY, sent_at timestamptz NOT NULL);
CREATE TABLE ghn_pending_links (
  id uuid PRIMARY KEY, merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL, warehouse_id uuid, environment text NOT NULL, shop_id text NOT NULL,
  partner_shop_id text NOT NULL, alias text NOT NULL, masked_phone text NOT NULL, phone_digest text NOT NULL,
  state text NOT NULL DEFAULT 'SENDING', attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  sent_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz, account_id uuid
);
CREATE INDEX ghn_pending_links_merchant_id_phone_digest_sent_at_idx ON ghn_pending_links(merchant_id, phone_digest, sent_at);
CREATE UNIQUE INDEX ghn_link_in_progress ON ghn_pending_links(merchant_id, environment, shop_id)
  WHERE state IN ('SENDING','PENDING','SUBMITTING','RECONCILE','GRANTED');
