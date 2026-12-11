CREATE TABLE platform_settings (
  key TEXT PRIMARY KEY,
  revision UUID NOT NULL,
  ciphertext TEXT,
  enabled BOOLEAN,
  CONSTRAINT platform_settings_value_check CHECK (
    (key IN ('ghn_sandbox', 'ghn_production', 'jt_sandbox', 'jt_production', 'google_maps_browser')
      AND enabled IS NULL)
    OR (key IN ('ghn_station_lookup', 'ghn_otp_linking', 'maps_embed')
      AND enabled IS NOT NULL AND ciphertext IS NULL)
  )
);
