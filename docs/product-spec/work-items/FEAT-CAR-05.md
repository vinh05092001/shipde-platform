# FEAT-CAR-05 — Rotate, revoke and expire a carrier account credential

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-05` |
| Feature ID | `FEAT-CAR-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 34, S02, EPIC-CAR |
| Dependencies | `TASK-FOUND-04` (MERGED). Consumes merged FEAT-CAR-02 Slice A1 (#709): connected GHN accounts, the carrier vault and `carrier_credential_versions`. Independent of the open FEAT-CAR-03 and FEAT-CAR-04 branches. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice A2, 2026-12-04; Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | `HIGH` — a carrier credential is replaced or destroyed; a wrong outcome leaves a leaked token usable or locks the shop out of its carrier |
| Allowed paths | Listed under Author boundary. Planning: this Work Item, its register row (34) and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family exact-head review |
| Branch | `feat/feat-car-05-b-v2` |
| Pull Request | A1 #863 (merged from `feat/feat-car-05-a1-r2`). A2 #915 merged. B pending, proposed title `[FEAT-CAR-05] Slice B: rotate or revoke a carrier credential from the accounts tab`. |

A1 authored in `.worktrees/car05-a1` on base `123bd691`. A2 authored in `.worktrees/car05a2` on base `0577cae1` (`origin/main`).

## Business outcome

A shop owner whose carrier token was changed at the carrier, is about to expire or may have leaked can replace it with a new token or revoke it outright. Rotation keeps the account and its history, stores the new token as a new vault version, erases the old one and asks for a fresh connection test. Revocation erases every stored version and retires the account permanently. Neither the old nor the new token ever appears in a response, audit entry, error or log. Later slices warn the owner before a declared expiry and mark the account EXPIRED when it passes. [FEAT-CAR-05](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration)

## Source references

| Authority | Requirement used here |
|---|---|
| [Feature catalog §3](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) | FEAT-CAR-05: expiry, revoke, rotate and no-secret logging. CAR-04 owns testing, CAR-07 health. |
| [Carrier account state](../docs/02-business/STATE-MACHINES.md#carrier-account) | ACTIVE → EXPIRED, EXPIRED → TESTING on rotate, ACTIVE → REVOKED. REVOKED has no outgoing edge. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md#carrier-account) | CarrierAccount.status includes EXPIRED and REVOKED. CredentialVersion is a reference to the secret store, never token text. |
| [Security, NFR and observability](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | Credential values only in the vault. Repeated credential failures are a monitored signal. |
| [Error, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Tenant + operation + key + request hash; same key and request replays, changed request IDEMPOTENCY_CONFLICT. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md), [BR-AUTH-18](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Carrier token connection is an owner-delegable permission; fresh server-verified MFA for sensitive configuration. |
| [SCR-CAR-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts) | Token expiry/rotation status column; rotate/revoke actions. |
| [FEAT-COM-09](FEAT-COM-09.md) | `EVT-COM-09-02` carrier token invalid/expiring is owned by CAR-05, with an `incident_id` per incident cycle. |
| [FEAT-CAR-02](FEAT-CAR-02.md) D5 | Vault ciphertext bound to tenant, account and version; the account row holds only the current version ID. |

## Preconditions and dependencies

FEAT-CAR-02 A1 is merged on the base. Connect still answers 503 everywhere until CAR-04 A2, so no production account exists before then and A1 is internal. The CAR-04 connection test moves TESTING to ACTIVE only while the tested version is current, which is exactly the hand-off rotation needs.

## Decisions

All decisions were taken by Claude on 2026-12-02 under the Operator's standing authorization. The Operator may override; dependent rows are then revised.

1. **D1 — Rotation from any live state goes to TESTING.** The state machine shows only EXPIRED → TESTING on rotate. A shop also rotates a working token proactively or after CAR-04 marks it INVALID (CAR-04 D5 sends new credentials here). A1 accepts rotation from TESTING, ACTIVE, DEGRADED, EXPIRED and INVALID and always lands in TESTING, because the new token is unverified. Every other state is 409 CARRIER_ACCOUNT_STATE_CONFLICT: REVOKED stays terminal, and a DRAFT or otherwise unconnected account must finish connecting first (an explicit allowlist, so a new status is refused until it is decided). Order inside the locked transaction: lock and read the account state, look up the Idempotency-Key receipt (a replay of an accepted key replays even if the account was revoked since), then check eligibility, and only then touch the vault (fingerprint, seal), so an ineligible account answers 409 even when the vault key is unavailable. Rationale: an unverified token must not inherit ACTIVE. STATE-MACHINES.md should gain the extra rotate edges when this merges; the product owner controls that edit.
2. **D2 — Authority.** Built-in OWNER with live `iam:connect_observe_token` and fresh server-verified MFA, re-read under the actor lock, for both commands. Delegated managers are out of A1. Foreign, missing and legacy (no environment) accounts return the same 404, audited in the caller's tenant without the requested ID, matching CAR-03.
3. **D3 — Erase on retirement.** Rotation marks the previous version SUPERSEDED, revocation marks every version REVOKED, and both empty the ciphertext and set `retired_at` in the same transaction. A database check makes a retired version with ciphertext impossible. There is no rollback to an old token; the owner rotates again. Rationale: a token the shop replaced or revoked must not remain decryptable.
4. **D4 — One transaction.** Authorization, the `FOR UPDATE` lock on the tenant-qualified account, the version writes, the account update and the masked audit commit together. An unexpected failure returns 503 with retry guidance and is logged with the error class name and correlation ID only, as a `formatStructuredLog` line on `console` (production runs Nest with `logger: false`, so a Nest `Logger` line would be lost).
5. **D5 — Idempotency.** Rotation requires `Idempotency-Key`. The receipt lives on the new version row: SHA-256 of the key and an HMAC (vault key) over operation, account and token, unique per tenant. Same key and body replay the original result; a changed body or account under the key returns 409 IDEMPOTENCY_CONFLICT. The rotation key namespace is separate from connect's.
6. **D6 — Revocation is naturally idempotent.** It needs no key: repeating it on a REVOKED account writes nothing and returns the same body. The response reports `credential_version: null` because no usable version remains. Pending CAR-04 test requests are left; CAR-04 refuses REVOKED accounts.
7. **D7 — Routes and placement.** `POST /api/v1/carrier-accounts/{id}/credential/rotate` and `.../credential/revoke`, 200 with `{ id, status, credential_version }`. They live in a new `apps/api/src/carrier-credentials/` module that imports CAR-02 helpers read-only, with its own catch-all filter (canonical envelope with `meta.correlation_id`; non-HTTP errors become 500 INTERNAL_ERROR without detail), so the open CAR-03 and CAR-04 branches merge cleanly.
8. **D8 — Credential bodies are read by a route-scoped reader.** A malformed, oversized (over 8 KiB) or non-UTF-8 JSON body fails before the controller, where the controller-scoped filter cannot reach it. `credential-body-parser.ts` reads the two routes itself, following the address preview reader, and answers 400 VALIDATION_ERROR or 413 PAYLOAD_TOO_LARGE in the canonical envelope without echoing the body. It is registered in `applyBodyParsers` (`apps/api/src/body-parsers.ts`), after the address reader and before `app.useBodyParser('json')`; `main.ts` and the HTTP spec both call `applyBodyParsers`, so AC-CAR-05-04's malformed-JSON request exercises the production order.
9. **D9 — Expiry is A2.** GHN publishes no token lifetime, so A2 lets the owner declare `expires_at` on rotation, sweeps ACTIVE/DEGRADED accounts past it to EXPIRED and emits `EVT-COM-09-02` with a new `incident_id` per cycle, resolving it after rotation and a successful test.
10. **D10 — Test database.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing or unparseable, so it never writes fixtures to a developer database.
11. **D11 — Declared expiry lives on the credential version (A2).** Rotation accepts an optional top-level `expires_at` (RFC 3339 date-time with offset, strictly in the future when first accepted, at most 10 years ahead). It is stored on the new version row (`carrier_credential_versions.expires_at`), because a declared lifetime belongs to one token, not to the account. It is part of the rotation receipt fingerprint, so the same key with a different expiry is 409 IDEMPOTENCY_CONFLICT; a replay is matched before the future check, so replaying after the date passed still returns the original result. Rotation without `expires_at` declares no expiry. The connect flow (CAR-02) declares none either; changing that is out of scope.
12. **D12 — Sweep to EXPIRED (A2).** A background sweep in the API process (once a minute, the CAR-07 maintenance pattern, a pass still running skips the next tick) finds ACTIVE or DEGRADED accounts with an environment whose CURRENT version's `expires_at` is at or before the database clock and which have no incident yet. Each account is handled in its own transaction: lock the tenant-qualified account `FOR UPDATE`, re-check, set the account EXPIRED, stamp the version with a new `expiry_incident_id`, write the `EVT-COM-09-02` opening outbox row and a system audit `carrier.credential.expired` (actor `system`, status and version numbers only). TESTING accounts are not swept: their token is unverified and CAR-04 decides them; a TESTING account that turns ACTIVE after its expiry is swept on the next tick. One account's failure is counted and retried on the next tick, never blocking the others; logs carry error class names only. Candidates are only accounts with work to do now (a due version, or an open incident that D14 would resolve now), taken in random order up to 500 per tick, so incidents that cannot resolve yet (EXPIRED, never rotated) never fill the batch and starve newly due accounts.
13. **D13 — One incident per expired version (A2).** An account leaves EXPIRED only by rotation (new version) or revocation, and a version expires at most once, so the version row carries the incident: `expiry_incident_id` (unique) and `expiry_resolved_at`. The envelope follows FEAT-COM-09 D6: condition `expiring` with the declared `expires_at` (`invalid` stays for failed authentication, a later producer), group key `<account>:expiring:<incident>`, source `carrier_credential_version`. A later expiry of a new version gets a new incident id, so it is a new notice.
14. **D14 — Resolution after rotation and a successful test (A2).** The same sweep resolves an open incident once its version is no longer CURRENT and the account is ACTIVE or DEGRADED, which CAR-04 allows only after a successful test of the newer current version; or once the account is REVOKED, because nothing remains to fix. It locks the account, claims `expiry_resolved_at` with a conditional update and writes the resolution outbox row (target group key as above, `resolution_id` = incident id). Like CAR-07, it waits while the opening row is still PENDING or PROCESSING, so a resolution never overtakes its own opening. CAR-04 code is not modified; resolution therefore lands on the first sweep tick after the test (at most about a minute).
15. **D15 — Slice B screen (2026-12-04, Claude).** Recorded under the Operator's standing authorization; rationale in each point.
    - *Status without expiry.* A2 (#915) stores a declared expiry on the credential version (D11) and the sweep marks the account EXPIRED (D12), but `listCarrierAccounts` exposes no expiry, rotation date or version, so the new "Thông tin xác thực" column derives the credential state from the account status alone (in use, new token awaiting test, rejected by the carrier, expired, revoked, not connected) and reads "Hạn dùng: chưa theo dõi". Showing a date the API does not provide would be fabricated data. An account the A2 sweep expired reads "Đã hết hạn, cần đổi token" and offers "Đổi token" (D1). The expiry date joins the column when the list contract carries it.
    - *Actions follow D1 and D6.* "Đổi token" shows for TESTING, ACTIVE, DEGRADED, EXPIRED and INVALID GHN rows; "Thu hồi" for every row that is not REVOKED. A REVOKED row shows neither and says to connect a new account.
    - *Confirmation.* Each action opens a modal that names the account and states the consequence. Revocation is irreversible, so its confirm button stays disabled until the owner ticks an explicit acknowledgement.
    - *Fresh MFA.* The modal says the action needs a recent two-factor sign-in. The web has no in-session step-up endpoint (`/auth/mfa/challenge/verify` is part of sign-in), so a `403 MFA_FRESH_AUTH_REQUIRED` answer turns the modal into a prompt to sign in again with MFA (the link clears the local session first) and nothing is retried automatically.
    - *Token handling.* The new token lives only in the modal's component state, never in storage, the URL or a log. It is cleared from the field as soon as the request is sent. A lost answer keeps the frozen key and token in memory only so "Gửi lại yêu cầu" replays the exact command (D5); closing the modal drops both and re-reads the list. A definite answer (any 4xx or a decoded 200) clears them.
    - *Result.* A committed rotation or revocation closes the modal, shows a `role=status` result on the row with the new state, the version number and the correlation ID, and re-reads the list. Failures show a `role=alert` text chosen from the status line and known error code, never server text, with the correlation ID. A `403 FORBIDDEN` locks both actions on every row for the session token.

## Author boundary

Claude authors Plan + A1 + A2 + B; an independent reviewer reviews each exact head. Allowed paths for A1:

- API: `apps/api/src/carrier-credentials/**`, one import line and one module entry in `apps/api/src/app.module.ts`, the body reader registration in `apps/api/src/body-parsers.ts` (`applyBodyParsers`, shared by `main.ts` and the HTTP spec; D8), test registration in `apps/api/package.json`.
- Storage: `prisma/schema.prisma` (CarrierCredentialVersion only) and `prisma/migrations/20261203130500_feat_car_05_credential_lifecycle/`.
- Contracts: `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated).
- Docs: this Work Item, register row 34, TRACEABILITY row.

`apps/api/src/carrier-accounts/**` is not modified.

Allowed paths for A2: `apps/api/src/carrier-credentials/**` (expiry input, sweep, incident producer, maintenance timer, module wiring, unit and supertest specs), `apps/api/test-manifest/390-carrier-credentials.txt`, `prisma/schema.prisma` (CarrierCredentialVersion only) and `prisma/migrations/20261205130000_feat_car_05_credential_expiry/`, the rotate request schema in `docs/product-spec/contracts/openapi.yaml` and the generated `packages/contracts/src/openapi.ts`, and the planning files. `apps/api/src/carrier-accounts/**`, CAR-04 and the notification consumer are not modified.

### Out of scope

For A1: declared expiry, the expiry sweep and the `EVT-COM-09-02` producer (A2). Still deferred after A2: an advance "expiring soon" warning before the declared date, the `invalid` condition on failed authentication, expiry declared at connect time and in the lifecycle response, and the SCR-CAR-01 expiry/rotation column and rotate/revoke actions (B). Delegated-manager authority, automatic test after rotation, GHTK/Viettel Post/J&T specifics, health (CAR-07) and the CAR-02 legacy import.

## Business rules and edge cases

- Tenant comes from the session; the account query carries `merchant_id`, `id` and non-null environment together. Grants and MFA are re-read on every command.
- The token is validated by shape only and never echoed: validation errors name fields, not values. It is sealed under a tenant/account/version key and reaches no response, audit, error or log.
- Rotation on a REVOKED account returns 409. Revocation on a REVOKED account is a no-op 200. A replayed rotation returns its original result even if the account changed afterwards.
- Revocation also clears the account's version pointer (`encrypted_credentials`) in the same transaction, so no erased version stays referenced.
- Audit actions `carrier.credential.rotated` and `carrier.credential.revoked` carry only status and version numbers (old and new, under the key `version`, which the audit redactor does not mask) with `reason = correlation_id:<id>`; `carrier.credential.denied` records the probe without the requested ID.

## API, event and data impact

Two operations, `rotateCarrierCredential` and `revokeCarrierCredential`, return `CarrierCredentialLifecycleResponse` with `meta.correlation_id`. Errors 400, 401, 403, 404, 409, 413, 500, 503 use the canonical envelope; `credential_version` is `type: [integer, 'null']`. Additive migration on `carrier_credential_versions`: `status` (CURRENT, SUPERSEDED, REVOKED; existing rows CURRENT), `retired_at`, `key_hash`, `fingerprint`, a unique (merchant, key_hash) index and two check constraints. No event is published in A1. A2 makes `expires_at` an optional rotation field (request only; the response is unchanged), adds `expires_at`, `expiry_incident_id` (unique) and `expiry_resolved_at` to `carrier_credential_versions` with a check that a resolution needs an incident, and publishes `EVT-COM-09-02` opening and resolution envelopes through the outbox.

## WHERE (key files)

- `apps/api/src/carrier-credentials/credential-lifecycle.controller.ts:37` — routes; RbacSeedGuard, SessionGuard, PermissionsGuard, catch-all filter.
- `apps/api/src/carrier-credentials/credential-lifecycle.service.ts:46` — rotate; revoke below it; `run` wraps authorization, lock, denial audit and the 503 mapping.
- `apps/api/src/carrier-credentials/credential-input.ts:26` — rotation input; field names only in errors.
- `apps/api/src/carrier-credentials/credential-error.filter.ts:30` — canonical envelope for every exception; non-HTTP errors logged by class name only.
- `apps/api/src/carrier-credentials/credential-body-parser.ts` — route-scoped JSON reader (D8).
- `prisma/migrations/20261203130500_feat_car_05_credential_lifecycle/migration.sql` — additive columns, index and checks.
- A2: `apps/api/src/carrier-credentials/credential-expiry.ts` — sweep: expire, open and resolve incidents (D12–D14); `credential-expiry-event.ts` — `EVT-COM-09-02` envelope and outbox keys; `credential-expiry-maintenance.ts` — the one-minute timer; `credential-input.ts` — `expires_at` parsing (D11).

## Acceptance matrix

IDs are local to this Work Item. Each row names one executable test. A1 covers AC-01–05.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-05-01 | A1. Owner rotates an ACTIVE account, replays the key, then reuses it with another token | 200 TESTING version 2. New version opens to the new token, old one SUPERSEDED and erased, account points at v2, one masked audit. Replay returns the same body; changed token 409 with no new row. | integration, HTTP + PostgreSQL |
| AC-CAR-05-02 | A1. Owner revokes a rotated account, revokes again, then tries to rotate | 200 REVOKED, every version REVOKED and erased, one audit. Repeat returns the same body without audit. Rotation 409 CARRIER_ACCOUNT_STATE_CONFLICT. | integration, HTTP + PostgreSQL |
| AC-CAR-05-03 | A1. Foreign owner, missing ID, legacy row, no session, non-owner, delegated custom role, stale MFA on both routes | Same 404 for foreign, missing and legacy; probe audited without the ID. 401 or 403 with the canonical code otherwise. Account and versions unchanged. | integration, two tenants |
| AC-CAR-05-04 | A1. Inspect responses, a rejected body, audit rows and captured logs after a rotation | Neither the original nor the new token appears in any sink. | integration, sinks |
| AC-CAR-05-05 | A1. Malformed rotation input and a non-HTTP failure reach the boundary | 400 lists only field names, never values. Non-HTTP error becomes 500 INTERNAL_ERROR with correlation and no detail. | unit |
| AC-CAR-05-06 | A2. Owner declares an expiry; the sweep passes it, then the owner rotates and the test succeeds | Account EXPIRED once, `EVT-COM-09-02` emitted with one incident_id, resolved after the successful test; a later expiry opens a new incident. | integration, worker |
| AC-CAR-05-07 | B. Owner views SCR-CAR-01 and rotates or revokes | Credential status shown (expiry date once the list contract carries it, D15); confirmation, fresh-MFA prompt, accessible result with correlation ID; token cleared from the form and never stored. | e2e, browser + live API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Rotate and revoke through HTTP | Two routes, version lifecycle, erase-on-retire, replay receipt, masked audit, catch-all filter, contract and migration. AC-01–05. About 400 production lines including contract and migration. |
| A2 — Expiry | Declared expiry on rotation, sweep to EXPIRED, `EVT-COM-09-02` incident producer and resolution after rotation and a successful test (D11–D14). AC-06. About 300 production lines including contract and migration. |
| B — Settings screen | SCR-CAR-01 status column and actions (D15). AC-07. |

- [x] T01 Write the A1 unit tests and capture RED.
- [x] T02 Implement A1 and the contract; unit tests GREEN; supertests written for the isolated gate.
- [x] T03 A2 expiry and notification producer (unit GREEN; the AC-06 HTTP + PostgreSQL subtest is written for the isolated gate).
- [x] T04 B screen with stubbed browser evidence (credential status column, rotate/revoke with confirmation and fresh-MFA prompt). Expiry date in the column waits for the list contract to carry it (D15).

## Constitution check

- [x] Tenant, permission and MFA re-read server-side on every command; cross-tenant negative test per route.
- [x] Credential confined to the vault; retired versions erased; masked audit; no secret in responses, errors or logs.
- [x] No VND amount and no external carrier call.
- [x] RED then GREEN recorded for the unit rows; supertests run in the isolated gate.

## Verify & RED

From `apps/api`:

```text
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-credentials/credential-lifecycle.unit.spec.ts
```

- RED (2026-12-02), by mutating the filter to answer 503 for non-HTTP errors and dropping the `credential` missing-name check: pass 0, fail 2 (AC-05 expected 500, got 503; expected `['Idempotency-Key', 'credential']`, got `['Idempotency-Key']`).
- GREEN: pass 2, fail 0.
- Supertests (`credential-lifecycle.supertest.spec.ts`, AC-01–04) are written but not run by the writer; the controller runs them against isolated PostgreSQL.
- A2 (2026-12-04), from `apps/api`: `bun test ./src/carrier-credentials/credential-expiry.unit.spec.ts`. RED by mutating `shouldResolve` to resolve while the account is still TESTING: pass 3, fail 1 (AC-06 cycle test). GREEN: pass 4, fail 0; the A1 unit file stays pass 2. The AC-06 HTTP + PostgreSQL subtest (appended to `credential-lifecycle.supertest.spec.ts`) runs the real sweep against the database; it stands in for the CAR-04 probe with the same conditional TESTING → ACTIVE update CAR-04 commits, because the A1 harness does not stub the GHN probe. It is written, not run by the writer.

## Verification commands

```text
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAR-05 --file docs/product-spec/work-items/FEAT-CAR-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-credentials/credential-lifecycle.unit.spec.ts src/carrier-credentials/credential-lifecycle.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:specs
pnpm ai:check
git diff --check
```

## Author checklist, review and receipt

- [ ] Carry per-AC results, the isolated supertest run and the `pnpm ai:check` summary into the PR.
- [ ] Codex records an independent exact-head verdict. This plan carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup at merge.

## Slice B — SCR-CAR-01 credential column and actions (D15)

Scope: AC-CAR-05-07. Web only, on the merged A1 routes; no API, contract or schema change.

- A "Thông tin xác thực" column on each Accounts-tab row, derived from the account status (EXPIRED from the A2 sweep included), with "Hạn dùng: chưa theo dõi" until the list contract carries the declared expiry.
- "Đổi token" and "Thu hồi" row actions with a confirmation modal, fresh-MFA notice and sign-in prompt on `MFA_FRESH_AUTH_REQUIRED`, a frozen Idempotency-Key for rotation replays, and an accessible row result with the correlation ID.
- Allowed paths: `apps/web/src/features/carriers/credential/**`, wiring in `apps/web/src/features/carriers/accounts/CarrierAccountsPanel.tsx` and the status labels in `apps/web/src/features/carriers/accounts/form.ts`, `apps/web/src/tests/carrier-credential-lifecycle.test.ts`, `apps/web/e2e/carrier-credential.interactions.spec.ts`, and the docs above.
- Evidence: unit tests for the response decoder, failure mapping, column labels and action eligibility; a stubbed Playwright interaction suite for the modal flows with an axe check. A live-API browser run is left to the CI interaction job and the release smoke; the writer has no local database.
- Deferred: the expiry date in the column (needs the declared expiry in the list contract) and an advance expiry warning, delegated-manager actions (out of scope, D2), an in-session MFA step-up (no endpoint).

## Residual limitations

After A2, expiry is detected only when the owner declared it on rotation (GHN publishes no lifetime, and connect declares none); there is no advance warning before the date. A rotated account stays TESTING until the owner runs the CAR-04 test. STATE-MACHINES.md does not yet show the D1 rotate edges. Connect remains closed, so A1 has no production traffic until CAR-04 A2.
