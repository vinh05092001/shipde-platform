# FEAT-CAR-ONB-G3 · Cài đặt nền tảng cho kết nối hãng

G3 only. G1 merchant UI, support-grant delegation, GHN OTP flow, station transport, and map UI remain separate. No carrier password collection.

| AC | Required behavior |
| --- | --- |
| G3-01 | Only shopless active platform admins with fresh server-verified MFA may list, replace, clear or check. Session, cookie origin and stale-tab rules remain in force. |
| G3-02 | Store GHN partner Token + ShopId and J&T platform signing key + apiAccount separately per environment, plus the Google Maps browser key; use the existing vault root with domain/revision-separated derivation. Lists and write results expose only four-character suffixes (never an entire short value); audit contains only key, actor, operation, revisions, boolean states and correlation. |
| G3-03 | Revision CAS rejects concurrent stale requests. Rotate or clear and audit atomically. Missing row falls back to legacy server config. Clear explicitly masks the fallback; next replacement creates a new revision. Unreadable override cannot fall back. |
| G3-04 | Flags are typed, default false absent an explicit fallback; database false wins. J&T resolves the saved pair on use and otherwise preserves the existing configured origin and env fallback; it cannot send across environments. Expose internal no-cache readers for GHN partner config, flags and Google Maps for later slices, not a browser read endpoint or live integration. |
| G3-05 | “Kiểm tra” checks the saved GHN pair with the read-only shop probe at the correct origin, not OTP/order creation. J&T requires a provider-issued test shop or a partner-only probe; present this explicitly, do not ask for a password, use a tenant's credential, or label a local format check as verified. Changed credentials or lost authorization invalidate a late result. |
| G3-06 | Vietnamese admin screen separate by credential/environment, write-only inputs clear after submit, confirm clear, display masked values, semantic status/error and flags. Signed-out or replaced sessions never render setting cards. |

Bootstrap still requires the existing vault key and infrastructure configuration. Migration must be applied before releasing the revised API. Existing J&T environment selection and live/disabled switch stay unchanged. This page cannot certify provider entitlement, spend, change PDP/OTP consent, or enable traffic to a downstream feature that is not shipped.

## Decisions

Clearing or rotating a platform credential stops new dispatches with the old credential. This instance reads the credential immediately before dispatch. Other instances refresh capability within 60 seconds. A request that read the credential before the clear or rotation may still complete with it. The carrier continues to accept the old credential until it is revoked at the carrier.
