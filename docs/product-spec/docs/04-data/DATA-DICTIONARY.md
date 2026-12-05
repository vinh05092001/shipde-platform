# Data Dictionary

This dictionary lists high-value fields. Machine schema and migrations must expand it without changing semantics.

## Tenant and user

| Entity.field                  | Type        |    Required | Notes                                                  |
| ----------------------------- | ----------- | ----------: | ------------------------------------------------------ |
| Tenant.id                     | UUID        |         Yes | Isolation key                                          |
| Tenant.name                   | string      |         Yes | Display name                                           |
| User.id                       | UUID        |         Yes | Platform identity                                      |
| User.email/phone              | string      | Conditional | At least one verified login identifier                 |
| User.status                   | enum        |         Yes | PENDING_VERIFICATION/INVITED/ACTIVE/SUSPENDED/DISABLED |
| User.email_verified_at        | timestamp   |          No | Timestamp of confirmed email verification              |
| User.phone_verified_at        | timestamp   |          No | Timestamp of confirmed phone OTP verification          |
| User.terms_accepted_at        | timestamp   |         Yes | Timestamp when Terms & Privacy Policy accepted         |
| User.terms_version            | string      |         Yes | Version of terms accepted (e.g. 2026.1)                |
| VerificationToken.token       | string      |         Yes | Single-use cryptographically random token / OTP        |
| VerificationToken.channel     | enum/string |         Yes | EMAIL/PHONE                                            |
| VerificationToken.expires_at  | timestamp   |         Yes | Token expiry deadline                                  |
| VerificationToken.consumed_at | timestamp   |          No | Null until verified                                    |
| Membership.tenant_id          | UUID        |         Yes | Never inferred from client payload alone               |
| Membership.scope_json         | JSON        |         Yes | Branch/warehouse/carrier-account scope                 |
| DeviceSession.mfa_verified_at | timestamp   |          No | Timestamp of MFA verification in this session          |
| DeviceSession.auth_assurance  | string      |         Yes | PASSWORD or MFA assurance level                        |

## Two-Factor Authentication (MFA)

| Entity.field                        | Type        | Required | Notes                                                  |
| ----------------------------------- | ----------- | -------: | ------------------------------------------------------ |
| MfaFactor.id                        | UUID        |      Yes | Factor identifier                                      |
| MfaFactor.user_id                   | UUID        |      Yes | User identity binding                                  |
| MfaFactor.merchant_id               | UUID        |      Yes | Tenant isolation key                                   |
| MfaFactor.type                      | enum/string |      Yes | TOTP                                                   |
| MfaFactor.status                    | enum/string |      Yes | PENDING / ACTIVE / RESET                               |
| MfaFactor.secret_ciphertext         | string      |      Yes | AES-256-GCM encrypted secret at rest                   |
| MfaFactor.key_version               | integer     |      Yes | Key version for secret encryption                      |
| MfaFactor.setup_expires_at          | timestamp   |       No | 10-minute setup expiration                             |
| MfaFactor.activated_at              | timestamp   |       No | Timestamp of valid TOTP activation                     |
| MfaFactor.reset_at                  | timestamp   |       No | Timestamp of administrator reset                       |
| MfaFactor.last_accepted_step        | bigint      |       No | Step replay protection                                 |
| MfaRecoveryCode.id                  | UUID        |      Yes | Recovery code verifier ID                              |
| MfaRecoveryCode.factor_id           | UUID        |      Yes | Foreign key to MfaFactor                               |
| MfaRecoveryCode.code_hash           | string      |      Yes | Non-reversible SHA-256 verifier                        |
| MfaRecoveryCode.consumed_at         | timestamp   |       No | Timestamp when consumed atomically                     |
| MfaChallenge.id                     | UUID        |      Yes | Challenge identifier                                   |
| MfaChallenge.challenge_hash         | string      |      Yes | SHA-256 hash of opaque 32-byte token                   |
| MfaChallenge.user_id                | UUID        |      Yes | Target user reference                                  |
| MfaChallenge.merchant_id            | UUID        |      Yes | Merchant tenant reference                              |
| MfaChallenge.expires_at             | timestamp   |      Yes | 5-minute challenge deadline                            |
| MfaChallenge.failed_attempts        | integer     |      Yes | Failed attempt counter (max 5)                         |
| MfaChallenge.consumed_at            | timestamp   |       No | Timestamp when verified and consumed                   |
| MfaChallenge.invalidated_at         | timestamp   |       No | Timestamp when invalidated by reset/expiry             |
| MfaAdminResetIdempotency.merchant_id | UUID | Yes | Tenant scope; unique with idempotency_key |
| MfaAdminResetIdempotency.idempotency_key | string | Yes | Idempotency-Key header of the admin reset (BR-AUTH-19) |
| MfaAdminResetIdempotency.target_user_id / reason | UUID / text | Yes | Request fingerprint; a different fingerprint with the same key is IDEMPOTENCY_CONFLICT |
| MfaAdminResetIdempotency.response | json | Yes | Original result replayed for the same request; written in the reset transaction |
| MfaFactor unique ACTIVE | index | - | Partial unique index on (user_id) WHERE status = 'ACTIVE' |

## Carrier account

| Entity.field                        | Type        | Required | Notes                                         |
| ----------------------------------- | ----------- | -------: | --------------------------------------------- |
| CarrierAccount.carrier_code         | enum/string |      Yes | GHN/GHTK/VIETTEL_POST/JT; VTP and JT_EXPRESS normalized at the API |
| CarrierAccount.external_account_ref | string      | Conditional | GHN shop ID; null (pending) for GHTK until verified (FEAT-CAR-02 D3) |
| CarrierAccount.status               | enum        |      Yes | DRAFT/TESTING/ACTIVE/DEGRADED/EXPIRED/REVOKED |
| CarrierAccount.permission_profile   | enum        |      Yes | OBSERVE/ACTION                                |
| CredentialVersion.secret_ref        | string      |      Yes | Reference to secret store, never token text   |
| CarrierCapability.capability        | enum        |      Yes | SERVICEABILITY/QUOTE/CREATE/...               |
| CarrierCapability.evidence_level    | enum        |      Yes | Official/partner/community/unverified         |

## Source order and parcel

| Entity.field                             | Type      |    Required | Notes                                    |
| ---------------------------------------- | --------- | ----------: | ---------------------------------------- |
| SourceOrder.source_system                | string    |         Yes | MANUAL/PANCAKE/...                       |
| SourceOrder.source_order_code            | string    |         Yes | Unique within tenant/source              |
| SourceOrder.status_as_of                 | timestamp | Conditional | Required for freshness-sensitive rules   |
| SourceOrder.expected_cod_vnd             | integer   |         Yes | >= 0                                     |
| SourceOrder.fee_payer                    | enum      |         Yes | SHOP/RECIPIENT/OTHER                     |
| Parcel.weight_gram                       | integer   |         Yes | > 0                                      |
| Parcel.length_cm/width_cm/height_cm      | integer   | Conditional | Required by carrier/rate when volumetric |
| Parcel.declared_value_vnd                | integer   |         Yes | >= 0                                     |
| Address.canonical_province/district/ward | string    |         Yes | User-confirmed if ambiguous              |
| Address.line1                            | string    |         Yes | PII; masked by permission                |

## Quote

| Entity.field                      | Type      |    Required | Notes                                                       |
| --------------------------------- | --------- | ----------: | ----------------------------------------------------------- |
| QuoteRequest.input_hash           | string    |         Yes | Address/parcel/service/COD version                          |
| CarrierQuote.availability         | enum      |         Yes | AVAILABLE/UNSUPPORTED/UNKNOWN_ERROR/ACCOUNT_ACTION_REQUIRED |
| CarrierQuote.total_fee_vnd        | integer   | Conditional | Required when AVAILABLE                                     |
| CarrierQuote.components_json      | JSON      |         Yes | Normalized fee components                                   |
| CarrierQuote.raw_response_ref     | string    |         Yes | Immutable evidence                                          |
| CarrierQuote.expires_at           | timestamp | Conditional | Provider or platform policy                                 |
| RoutingDecision.algorithm_version | string    |         Yes | HUMAN or version                                            |
| RoutingDecision.override_reason   | string    | Conditional | Required on policy override when configured                 |

## Shipment

| Entity.field                     | Type   |    Required | Notes                                   |
| -------------------------------- | ------ | ----------: | --------------------------------------- |
| Shipment.id                      | UUID   |         Yes | Ship Dễ ID                              |
| Shipment.carrier_account_id      | UUID   |         Yes | Scope                                   |
| Shipment.waybill                 | string | Conditional | Set after successful create/manual link |
| Shipment.normalized_waybill      | string | Conditional | Unique with carrier account             |
| Shipment.canonical_status        | enum   |         Yes | Derived lifecycle                       |
| Shipment.selected_quote_id       | UUID   | Conditional | Required for API-created shipment       |
| ShipmentCommand.idempotency_key  | string |         Yes | Unique within tenant/command type       |
| ShipmentCommand.outcome          | enum   |         Yes | PENDING/SUCCEEDED/FAILED/UNKNOWN        |
| TrackingEvent.provider_event_key | string | Conditional | Dedupe key                              |
| TrackingEvent.raw_status         | string |         Yes | Never discarded                         |
| TrackingEvent.canonical_status   | enum   | Conditional | Null if unmapped                        |

## Audit and settlement

| Entity.field                              | Type    |        Required | Notes                                          |
| ----------------------------------------- | ------- | --------------: | ---------------------------------------------- |
| RateContractVersion.effective_from/to     | date    | Yes/conditional | Non-overlap for approved versions              |
| RateRule.source_clause                    | string  |             Yes | Page/clause/evidence                           |
| RateRule.approval_status                  | enum    |             Yes | DRAFT/REVIEW/APPROVED/REJECTED                 |
| SettlementPolicyVersion.opening_carry_vnd | integer |             Yes | Confirmed source                               |
| AuditRun.input_snapshot_hash              | string  |             Yes | Immutable reproducibility                      |
| ProcessingResult.status                   | enum    |             Yes | Exactly one processing status                  |
| Finding.type                              | enum    |             Yes | COD/FEE/WEIGHT/SURCHARGE/DUPLICATE/MISSING/... |
| Finding.suspected_amount_vnd              | integer |             Yes | Separate evidence level                        |
| SettlementBatch.carrier_transfer_status   | enum    |             Yes | NOT_REPORTED/REPORTED                          |
| SettlementBatch.bank_status               | enum    |             Yes | NO_DATA/UNMATCHED/FULL/SHORT/OVER              |
| BatchBankAllocation.amount_vnd            | integer |             Yes | > 0, constrained totals                        |

## Case and claim

| Entity.field                            | Type      |    Required | Notes                                 |
| --------------------------------------- | --------- | ----------: | ------------------------------------- |
| DiscrepancyCase.status                  | enum      |         Yes | State machine value                   |
| DiscrepancyCase.internally_verified_vnd | integer   |         Yes | Not carrier accepted                  |
| DiscrepancyCase.carrier_accepted_vnd    | integer   |         Yes | May be unpaid                         |
| DiscrepancyCase.received_vnd            | integer   |         Yes | Bank/payment evidence                 |
| Evidence.sha256                         | string    |         Yes | Integrity after ingestion             |
| Evidence.server_captured_at             | timestamp | Conditional | Direct capture evidence               |
| ClaimSubmission.mode                    | enum      |         Yes | CONFIRM_FIRST/AUTO_POLICY             |
| ClaimSubmission.provider_reference      | string    | Conditional | Set after provider acknowledgment     |
| RecoveryReceipt.amount_vnd              | integer   |         Yes | One of multiple installments          |
| RecoveryReceipt.bank_transaction_id     | UUID      | Conditional | Required to state bank-proven receipt |

## Data classification

- Restricted: credentials, bank statements, raw files, recipient contact/address, evidence media.
- Confidential: contracts/rates, COD, claims, billing.
- Internal: operational statuses, system logs without secrets.
- Public: published help/status content only.
