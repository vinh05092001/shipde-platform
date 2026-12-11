# FEAT-CAR-02 — Connect a shop's own carrier accounts

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-02` |
| Feature ID | `FEAT-CAR-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 31, S02, EPIC-CAR |
| Dependencies | `TASK-FOUND-04` (MERGED), FND → CAR. Consumed foundation features and catalog evidence below. |
| Assigned author | `CODEX` (Slice A1 started by Codex pool profile codex-1; finished by Claude on 2026-12-02 after a quota stop, under the Operator's standing authorization). Slice A2a authored by Claude on 2026-12-02 under the same authorization. Slice B (web UI) authored by Claude on 2026-12-02 under the same authorization. Slice A2b authored by Claude on 2026-12-04 under the same authorization |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | `HIGH` — tenant isolation, delegated access and recoverable carrier credentials |
| Allowed paths | Planning: `docs/product-spec/work-items/FEAT-CAR-02.md` and only the FEAT-CAR-02 row of `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`. Proposed implementation paths are listed under Author boundary. Event-audit slice (2026-12-09): `apps/web/src/features/carriers/catalog/CarrierCatalogView.tsx`. |
| Reviewer | Claude reviewed the plan. Slices A1, A2a, A2b and B contain Claude-written code, so Codex performs the cross-family exact-head review |
| Branch | `feat/feat-car-02-b5-action-connect` |
| Pull Request | Slice A1 merged as #709 (`8addb12a`). Slice B merged as #729 (`e79843e0`, `feat/feat-car-02-b`). Slice A2b merged as #938 (`875f3f35`, `feat/feat-car-02-a2b`). Slice A2a merged as #779 (`feat/feat-car-02-a2`). |

Planning used `.worktrees/plan-car02` at `5d10b8ca`. Slice A1 was authored in `.worktrees/car02-a1` on base `02a81254` and merged as #709. Slice A2a is authored in `.worktrees/car02-a2` on base `10c316ce` (`origin/main`). Slice B was authored in `.worktrees/car02-b` on base `6ccd8ad0`. Slice A2b was authored in `.worktrees/car02a2b` on base `1b380748` and merged as #938. D1–D4 are decided below; Slice A2a decisions are D12–D19 (plus D23 Operator Decision 2026-12-05); Slice A2b decisions are D20–D22; Slice B decisions B1–B6 follow.

## Business outcome

A shop owner can save credentials for two accounts with the same carrier, distinguish them by alias and scope, and find both after signing in again. The shop keeps its existing carrier contracts. A delegated user sees only accounts within their authority. Each account has its own protected credential and a visible verification state so later quoting and shipment actions can use the right account. A saved account alone confers no carrier permission or evidence of serviceability. [DEC-002 and catalog decision](../docs/00-control/BASELINE-AND-DECISIONS.md#product-decisions) · [Before shipment](../docs/01-product/PRODUCT-VISION-SCOPE.md#before-shipment) · [FEAT-CAR-02](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration)

## Source references

| Authority | Requirement used here |
|---|---|
| [Baseline](../docs/00-control/BASELINE-AND-DECISIONS.md#product-decisions), [vision](../docs/01-product/PRODUCT-VISION-SCOPE.md#boundaries), [catalog §3](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) | DEC-002/003/005, HUMAN-DECISION-FEAT-CAR-01-2026-10-31. CAR-01 supplies identities, CAR-02 owns connection, CAR-03 through CAR-09 own subsequent operations. |
| [Actors](../docs/01-product/ACTORS-PERSONAS.md), [PR-01 Onboard a shop](../docs/02-business/END-TO-END-PROCESSES.md#pr-01-onboard-a-shop), [RBAC](../docs/02-business/RBAC-APPROVAL-MATRIX.md), [rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | SHOP_OWNER, OPS_MANAGER, SHIPDE_OPERATOR. Connect observe token, grant action permission, support consent and expiry. BR-AUTH-18, BR-AVL-01/02. UC-SHIP-01 consumes active accounts. |
| [Carrier account state](../docs/02-business/STATE-MACHINES.md#carrier-account), [dictionary](../docs/04-data/DATA-DICTIONARY.md#carrier-account), [DBML](../docs/04-data/schema.dbml), [ERD](../docs/04-data/DOMAIN-MODEL-ERD.md#carrier-and-shipping) | ST-CARRIER-ACCOUNT, carrier_accounts, CarrierAccount.external_account_ref, CredentialVersion.secret_ref, CarrierCapability. |
| [OpenAPI](../contracts/openapi.yaml), [API conventions and command response](../docs/05-api-integrations/INTERNAL-API.md), [error and retry rules](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | listCarrierAccounts, connectCarrierAccount, CarrierAccountInput, separate testCarrierAccount, CommandAccepted and canonical errors. |
| [GHN](../docs/05-api-integrations/GHN.md#required-implementation-rules), [GHTK](../docs/05-api-integrations/GHTK.md#required-implementation-rules), [capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md#interpretation), [open issues](../docs/09-delivery/RISKS-OPEN-ISSUES.md#current-open-issues) | GHN shop_id and token, GHTK shop token and configured partner source. OI-001/002 govern partner evidence for Viettel Post and J&T Vietnam. |
| [Screen specifications](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts), [navigation](../docs/03-ux/INFORMATION-ARCHITECTURE.md#route-catalog), [UX rules](../docs/03-ux/DESIGN-SYSTEM-UX-RULES.md#accessibility) | SCR-CAR-01 Accounts tab at /settings/carriers and SCR-ONB-01 step 4. |
| [Security controls](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md#security-controls), [ADR-006](../docs/06-architecture/ADR.md#adr-006-carrier-adapter-boundary), [acceptance journeys](../docs/08-testing/ACCEPTANCE-AND-E2E.md), [backlog](../docs/09-delivery/BACKLOG-DEPENDENCIES.md#planning-rules) | Vault-only secret values, tenant-scoped access, immutable audit, E2E-01 (onboarding segment), E2E-10 (isolation), FND → CAR. |

## Preconditions and dependencies

Register row 31 names TASK-FOUND-04 (merge `9d101f4e`) and the epic dependency graph. AUTH-06 sessions, RBAC-01/02 roles and resource scopes, ORG-01/02 shop and warehouse, and ONB-01 onboarding are marked MERGED. The catalog API and UI are present in the local base at `c6e71fcb` (#490) and `ce434dca` (#543). The CAR-01 row still says IN_PROGRESS (D9). Use the catalog for identity only. CAR-04 will consume a test request and establish verification evidence. SEC-02 owns temporary support access. Neither dependency may be simulated as a live grant or a successful provider test.

## Decisions and gaps

Decisions D1–D4 were adopted by the controller on 2026-12-02 under the Operator's standing authorization, each taking the recommended option. If the Operator picks another option, Claude updates the dependent rows before assignment.

1. **D1 — First connection while testing is unavailable. DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization: the recommendation below is adopted; the Operator may override.** OpenAPI promises 202 “Connection test queued”, the catalog assigns execution to CAR-04, and PR-01 requires a test. The sources do not settle what shops can do before that service is available. **Recommend** preserving the published contract, enabling connect only where a durable test queue can be serviced and showing temporary unavailability elsewhere. Alternative: allow a save-only DRAFT with a separately specified response and an explicit later test. A save-only response requires an approved contract change. A1 exercises the former contract with a test-only consumer.
2. **D2 — Who can list account metadata? DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization: the recommendation below is adopted; the Operator may override.** GET promises accounts “in scope”. The RBAC matrix names connect/grant actions and gives Finance view of shop configuration, but has no account-list row. **Recommend** owners and principals authorized to connect in the current scope may list redacted metadata. Alternative: add separate read-only access for selected operational/finance roles within their assigned account scopes. Record the role/capability table including custom roles and scoped support. Catalog-read permission alone grants no access to private accounts.
3. **D3 — External account reference at entry. DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization: the recommendation below is adopted; the Operator may override.** The dictionary requires external_account_ref, DBML permits null, and CarrierAccountInput omits it. GHN identifies a shop_id. GHTK documents a token without a corresponding mandatory account identifier. **Recommend** requiring the documented GHN identifier and allowing a pending reference for token-only providers until verified. Alternative: require the merchant to supply a documented carrier reference for every connection and block providers without one. Align dictionary, DBML and API after selection. Never derive a display identifier from a secret.
4. **D4 — Account environment and initial warehouse scope. DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization: the recommendation below is adopted; the Operator may override.** SCR-CAR-01 displays both, while the connect schema has neither. **Recommend** an explicit sandbox/production choice and an explicit authorized whole-shop or warehouse scope at connection. Alternative: derive environment from governed deployment configuration and bind the account to the authorized shop, with warehouse assignment through a subsequent scoped workflow. Decide the handling of old callers that omit these fields. No silent production default or implicit widening of a delegated grant.

The following are recommendations for **Claude as controller** under standing authorization. They do not require the planner to select a provider, grant a role or approve a release.

5. **D5 — Data and vault boundary.** Current Prisma requires encrypted_credentials on the account row, defaults status to lowercase active, and makes (merchant_id, label) unique. DBML requires (tenant_id, carrier_code, alias). Recommend preserving account UUIDs and merchant/shop ownership, moving material to an isolated encrypted vault with separately managed keys and keeping only a scoped version reference in application data. Reuse the existing Merchant shop mapping. Prefer a transactionally written encrypted vault with authenticated encryption, tenant/account/version binding, restricted access and a dedicated externally supplied key. Never reuse the MFA key. If Claude selects an external manager, use staged version references and idempotent orphan reconciliation on abort/timeout.
6. **D6 — Queue, replay and failure.** The published POST lacks the idempotency header used by the separate test command. Recommend a client-stable key scoped to tenant + operation, keyed request fingerprint covering the credential without retaining its value, and an atomic account/version/audit/test request commit. Preserve the documented input for existing clients or explicitly version any required addition. Reuse the transaction pattern in OutboxService. Its current dispatcher handles only smoke events. Prefer a dedicated durable test-request queue/claim contract for CAR-04 over sending carrier data to that dispatcher. Check worker availability under D1. A timeout after commit must be recoverable by the original key.
7. **D7 — Codes, profiles and states.** The dictionary mentions VTP/custom. The higher-priority CAR-01 decision fixes GHN, GHTK, VIETTEL_POST and JT and the boundary aliases VTP/JT_EXPRESS. Use these identities. The state machine includes TESTING → INVALID, omitted by the dictionary. Recommend representing INVALID for CAR-04 consumers and aligning the dictionary. Use DRAFT at capture and TESTING only on durable acceptance. A requested OBSERVE/ACTION profile is stored separately from verified capability. Only owner or explicitly delegated manager may authorize ACTION. CAR-03 owns later grant/change behavior.
8. **D8 — Existing user paths.** The legacy Next API reads global memory and simulates connection/tier changes. Recommend removing that entry point after checking callers or forwarding supported requests through the same authenticated API. Retire the tier toggle. SCR-ONB-01 and PR-01 require testing, but onboarding currently counts any account or stored completion. Require verified evidence for this step in both automatic and manual completion paths, retaining reset semantics. Preserve historical data, surface missing evidence and keep the catalog tab usable.
9. **D9 — Handoff and traceability.** CAR-01's register status trails the merged code. The traceability table has no dedicated CAR-02 row. Recommend Claude verify the merged catalog surface, record the discrepancy separately, and bind CAR-02 to PR-01, SCR-CAR-01 and the local AC IDs on implementation. This assignment explicitly routes authoring to CODEX and review to Claude, superseding the template's older author examples. The row moved to IN_PROGRESS when D1–D4 were adopted and Slice A1 started.
10. **D10 — Legacy credentials and access.** Seeds currently place synthetic JSON in encrypted_credentials. Legacy tier, lowercase status and placeholder tokens cannot prove an assigned profile, environment or successful test. Recommend an additive migration, an idempotent restricted import of independently validated legacy ciphertext into the vault, and re-entry for unrecognized material. Preserve relational IDs and dependent history. Clear a legacy copy only after verified migration under an approved cleanup procedure. Unmigrated rows cannot authorize operations. Keep real secrets out of data migrations and fixtures.

11. **D11 — POST contract compatibility. DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization.** The A1 OpenAPI change adds a required Idempotency-Key and the D3/D4 body fields to the unversioned POST. The repository has no earlier Nest implementation of this POST and no POST caller (only a GET caller), so A1 is the first implementation of the operation, not a breaking change to a live contract. Older or incomplete clients receive 400 VALIDATION_ERROR listing every missing name. No version bump is needed for A1.

12. **D12 — Slice A2 split. DECIDED 2026-12-02 by the controller (Claude).** A2 spans seven ACs across the API contract, a data migration, onboarding and the web prototype. Slice A2a ships the cohesive contract part: AC-06 authorization table and ACTION, AC-07 GHN/GHTK forms, AC-08 codes and partners, and AC-12 legacy-route closure. Slice A2b keeps AC-09 (test consumer contract), AC-10 (legacy migration and the tenant + carrier + alias constraint) and AC-11 (truthful onboarding). AC-11 needs verification evidence that only exists once AC-09 delivers a consumer, so the three stay together.
13. **D13 — Partner carriers. DECIDED 2026-12-02 by the controller (Claude).** VIETTEL_POST and JT, and their aliases VTP and JT_EXPRESS, return 409 PARTNER_CONFIRMATION_REQUIRED with manual/file guidance in `next_action`. The code is checked before any other field, so the credential is never read, validated or stored. The live connect permission is checked first, so a denied caller still gets 403. Alias matching is case-sensitive, as in CAR-01, through an own-key Map; `vtp` and `constructor` are unknown codes (400).
14. **D14 — GHTK reference and ACTION. DECIDED 2026-12-02 by the controller (Claude), applying D3 and D7.** GHTK requires `external_account_ref: null` (pending until verified); a GHTK string or a GHN null is a field error. ACTION requires `iam:grant_action_permission` on top of the connect permission (refined by Operator Decision D23 on 2026-12-05 to match FEAT-CAR-03's fresh MFA and role/delegation authorizer). The account stores `permission_profile = ACTION` with `tier = L0_OBSERVE` and `status = TESTING`, so the request confers no capability. The replay fingerprint now covers carrier and profile; no command was ever accepted in a deployed environment (D1 keeps connect at 503), so no stored fingerprint changes meaning. After main's CAR-04 A2 consumer, D18 keeps GHTK at 503 because only GHN is consumed.
15. **D15 — Isolation and races. DECIDED 2026-12-02 by the controller (Claude).** Connect runs `lockAndAuthorizeActor` in RepeatableRead. A lost race shows up as P2002 (alias or key) or P2034 (serialization) and is retried once in a fresh transaction, which then sees the winner and returns the replay, 409 IDEMPOTENCY_CONFLICT or 409 CARRIER_ACCOUNT_ALIAS_CONFLICT. A second unique failure is not a race, so it keeps the A1 outcome-unknown 503 instead of a 409. The read-only list uses ordinary reads on one RepeatableRead snapshot and re-reads the session there (401 SESSION_INVALID, `next_action: LOGIN`).
16. **D16 — Legacy route and transport. DECIDED 2026-12-02 by the controller (Claude), applying D8.** The prototype `/api/carrier-accounts` route answers 410 ENDPOINT_RETIRED for GET and POST without reading the request or the in-memory store. No web code calls it. The new list is sent with `Cache-Control: private, no-store` and no ETag. POST bodies are read by a route-scoped strict JSON reader (16 KB, the address preview reader parameterized). The filter catches everything and passes a body through only when it is canonical.

17. **D17 — Review round 1 fixes. DECIDED 2026-12-02 by the controller (Claude).** The list and connect re-read the session with every SessionService rule, including the 30-day inactivity limit (`inactivityThreshold`, exported from session.service), so a lapsed session gets 401 SESSION_INVALID with `next_action: LOGIN`; the filter adds LOGIN when `lockAndAuthorizeActor` omits it. The credential is validated only after profile and target authorization, so a denied caller always gets an audited 403. The filter rebuilds field errors from string field, code and message only. Unexpected list failures are logged by class name with a UUID-only correlation id (`withheld:<uuid>` otherwise). CarrierAccountInput is one variant per carrier (GHN numeric reference, GHTK null, partners), and blank aliases or tokens fail the schema as they fail the API.

18. **D18 — Carrier-aware connect availability (merge review round, 2026-12-03). DECIDED 2026-12-03 by the controller (Claude), applying D1 and D14 after main's FEAT-CAR-04 A2 consumer.** Availability is asked per carrier and environment: `CAN_SERVICE_TEST(carrier_code, environment)` delegates to `ConnectQueueConsumer.canServiceCarrier`, which is true only for the carriers the consumer claims and probes (`CONSUMED_CARRIERS = ['GHN']`, matching `connect-claim.ts` and the consumer's GHN account read) and only where `canService(environment)` (vault key + probe endpoint) holds. A GHTK connect therefore answers 503 CARRIER_VERIFICATION_UNAVAILABLE and saves nothing, instead of 202 with an account left TESTING forever, until a GHTK probe and consumer exist. ACTION-profile accounts are claimed and probed by the consumer exactly like OBSERVE ones; that is consistent with D14 (the tier stays L0_OBSERVE and a passed test grants no ACTION capability), and is recorded here because connect can now actually open where the GHN consumer is configured.

19. **D19 — Replay of commands accepted by A1 (merge review round 2, 2026-12-04). DECIDED 2026-12-04 by the controller (Claude), applying AC-CAR-02-04.** Main's A1 stored the connect fingerprint over `{alias (trimmed, not NFC-normalized), environment, external_account_ref, shop_id, warehouse_id, token}`; A2 adds `carrier_code` and `permission_profile` and NFC-normalizes the alias. A stored command replays when its fingerprint equals the A2 form or, for a GHN OBSERVE request only (the one shape A1 accepted), the A1 form of the same request. An identical retry of an A1-accepted command therefore returns its original command and account IDs; any changed body (token, profile, scope, alias) still gets 409 IDEMPOTENCY_CONFLICT. A1 limited the trimmed alias to 128 UTF-16 units before NFC, and NFC can expand it (65 × U+0344 is 130 code points). A GHN OBSERVE request whose trimmed alias fits A1's limit therefore passes input validation and reaches the replay lookup; if no command is stored under its key, it is refused there with the same 400 VALIDATION_ERROR on `alias` (after authorization), so a new account never takes an alias over 128 code points once NFC.

20. **D20 — The durable test consumer for D1 (Slice A2b). DECIDED 2026-12-04 by the controller (Claude), applying D1 and D6.** FEAT-CAR-04 Slice A2 (#834) merged the consumer D1 waited for: `ConnectQueueConsumer` claims a queued CONNECT request with SKIP LOCKED and a lease, opens exactly the credential version the request names, probes once and records one outcome under the claim. CAR-02 adopts it as its test consumer instead of writing a second one. The policy is: connect is open for an environment only where that consumer can service it (vault key and probe endpoint, `CAN_SERVICE_TEST`); elsewhere POST answers 503 CARRIER_VERIFICATION_UNAVAILABLE and writes nothing. One command identity (tenant + Idempotency-Key) yields one request; a replay returns it and enqueues nothing. A request has exactly one recorded outcome; a consumer that loses its lease is replaced after the lease, and a request claimed more than three times is closed as CARRIER_UNAVAILABLE without a probe. Only a provider answer moves TESTING to ACTIVE; a skipped, failed or unanswered probe never reports success. A2b adds no production code for this AC; it adds the CAR-02 acceptance tests that pin the policy.
21. **D21 — Legacy rows and the alias constraint (Slice A2b). DECIDED 2026-12-04 by the controller (Claude), applying D5, D7 and D10.** Legacy rows are those without an environment (A1 and later always set one). The migration keeps every ID, relation, label, tier and stored legacy credential. It copies each legacy row's original status into a new nullable `legacy_status` column and sets `status = 'DRAFT'`, once (rows whose `legacy_status` is already set are skipped, so a rerun changes nothing). Lowercase `active` and other legacy values therefore no longer read as verified anywhere, and the original value is kept for recovery. No legacy ciphertext is imported into the vault: a legacy row has no credential version, so neither the consumer nor the connection test can open it; the shop re-enters the credential through connect (D10 re-entry). Clearing the legacy copy waits for an approved cleanup procedure. Uniqueness moves from (merchant, label) to the DBML key (merchant, carrier_code, label): the new unique index is created before the old one is dropped, so there is no window without a constraint, and existing data already satisfies it because the old key is stricter (no dedupe step is needed; the migration fails rather than merging rows if it were ever violated). The connect alias check is scoped to the carrier to match. The default status for direct inserts stays `active` because fixtures in other features depend on it; every product write sets its status explicitly.
22. **D22 — Truthful onboarding step 4 (Slice A2b). DECIDED 2026-12-04 by the controller (Claude), applying D8.** SCR-ONB-01 step 4 (CARRIER_ACCOUNT) counts only scoped verification evidence: a SUCCEEDED connection test of this shop, checked after the onboarding reset epoch (if any), of an account that is ACTIVE with an environment, where the tested credential version is still the account's current one. A saved, queued, failed or legacy account, a stored `completed_steps` entry and a stale client completion do not count. Automatic evaluation (GET, dismiss, every recomputation) drops a stored CARRIER_ACCOUNT completion that has no evidence, and an explicit POST `/onboarding/steps/CARRIER_ACCOUNT/complete` without evidence answers 400 CARRIER_VERIFICATION_REQUIRED and writes nothing. TEST_ORDER keeps CARRIER_ACCOUNT as a prerequisite, so it stays blocked until the evidence exists. A rotated credential (CAR-05) needs its own successful test before the step counts again.
23. **D23 — Direct creation in ACTION reuses CAR-03 authority and fresh MFA. DECIDED 2026-12-05 by the Operator ("Cho phép tạo ACTION với cùng kiểm tra MFA và quyền"), resolving the L4 policy ambiguity between CAR-02 A2a and CAR-03.** Direct `POST /api/v1/carrier-accounts` with `permission_profile: 'ACTION'` is permitted only after passing the exact same authorization and fresh MFA checks as `FEAT-CAR-03`: under the locked tenant (`FOR NO KEY UPDATE`) and locked actor/session (`lockAndAuthorizeActor` + `assertLiveSession`), `CarrierAccountsService.connectOnce` calls `profileScope(tx, actorSnapshot, permSet)` (built-in `OWNER` without `custom_role_id`, or actively delegated `OPS_CSKH` with merchant `custom_role_id`, live `iam:grant_action_permission`, and non-empty `warehouse_scopes` and `carrier_account_scopes`), then checks `isMfaAssuranceFresh(actorSnapshot.authAssurance, actorSnapshot.mfaVerifiedAt)` (403 `MFA_FRESH_AUTH_REQUIRED` otherwise), followed by `authorizeTarget` for locked tenant/scope. Denial runs before credential validation, replay lookup, availability check, or any account, credential, audit success or queue writes (denials are audited outside the rolled-back transaction as `carrier.connect.denied` with the safe canonical outcome code). `OBSERVE` remains unaffected (no fresh MFA or grant permission required), and unconfigured/nonconsumed carriers or environments (such as `GHTK` under the GHN-only consumer) stay truthful (503 `CARRIER_VERIFICATION_UNAVAILABLE`, zero writes).

24. **Slice B decisions (Claude, 2026-12-02, under the Operator's standing authorization).** Slice B consumes only the API merged in A1 and adds no endpoint.
    - **B1 — Connect is offered only for GHN OBSERVE.** A1 rejects every other carrier and profile, so the form fixes carrier and profile and links to the GHN catalog entry. GHTK, partner guidance and ACTION wait for A2.
    - **B2 — Shop or warehouse scope.** The current shop comes from the session. The default whole-shop choice sends `warehouse_id: null`. The warehouse picker requests the actor-scoped warehouse list and sends the chosen warehouse ID. The API rechecks authority over the target, and the browser keeps the chosen scope and request key when retrying an uncertain submission.
    - **B3 — Connect visibility follows D2.** The list is readable only with the connect permission, so the Connect button appears only after a successful list. A 403 list shows the forbidden state with no Connect action.
    - **B4 — Idempotency key per command.** The browser generates a key on the first submit and keeps it only while the outcome is unknown (a 5xx other than CARRIER_VERIFICATION_UNAVAILABLE, or a transport failure). The form then becomes read-only and offers "Gửi lại yêu cầu", which resends the identical body and key, so A1's replay returns the original command instead of adding an account. The form is read-only while a request is in flight, and the retry replays the frozen key and body, never the current fields. Any definite answer clears the key; any other 4xx counts as definite. Only A1's exact acknowledgement (202, `PENDING`, UUID ids, `meta.correlation_id`) counts as queued; any other 2xx counts as unknown. List rows must match the closed CarrierAccountSummary schema (enums, UUID scope), otherwise the list shows its error state. After an unknown outcome, every later rejection in that dialog (including 401/403 and fresh-key submits) says the first request may have been saved and asks the shop to check the list. Dismissing while a request is pending or unknown refetches the list, and the page refetches again when the request settles, even after a tab switch; a late answer never touches a newly opened dialog. The tab buttons keep `?tab` in the URL so a reload stays on the chosen tab. The sign-in links clear the local session before navigating.
    - **B5 — Secret handling.** The token lives only in the dialog's React state, is sent only in the POST body and is discarded when the dialog closes. It is cleared after 401 and 403, where it cannot be reused, and kept in memory after 400, 409, D1 unavailability and unknown outcomes so the shop can correct or replay without retyping. It never enters storage, URL, logs or telemetry. Server messages are not rendered; the UI shows its own Vietnamese copy and a correlation ID only when it matches `^[A-Za-z0-9._:-]{1,128}$`.
    - **B6 — D1 in the UI.** While CAR-04 has no consumer, the deployed POST answers 503 CARRIER_VERIFICATION_UNAVAILABLE. The dialog states that nothing was saved and keeps the fields. A 202 is announced as queued and unverified, never as connected.

## Author boundary

CODEX is the assigned L4 author. Claude reviews this plan, resolves technical choices and independently reviews implementation. The operator owns D1–D4. Stop at unresolved clarification before assigning code. Protect gates, baselines and production configuration.

Proposed implementation paths, after review:

- API and tests: `apps/api/src/carrier-accounts/**`, `apps/api/src/app.module.ts`, `apps/api/src/rbac/rbac.constants.ts`, `apps/api/src/onboarding/onboarding.service.ts`, `apps/api/src/onboarding/onboarding*.spec.ts`, `apps/api/package.json`.
- Storage and config: `prisma/schema.prisma`, `prisma/migrations/*_feat_car_02*/migration.sql`, `packages/config/src/index.ts`, `infra/docker/seed.ts`. Keep the account-specific vault adapter and queue writer in the carrier-accounts module.
- Contracts: `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, the carrier-account sections of `docs/product-spec/docs/04-data/{DATA-DICTIONARY.md,schema.dbml}` and the CAR-02 entry in `docs/product-spec/docs/00-control/TRACEABILITY.md`.
- Web and evidence: `apps/web/src/app/settings/carriers/page.tsx`, `apps/web/src/app/api/carrier-accounts/route.ts`, `apps/web/src/features/carriers/accounts/**`, `apps/web/src/tests/carrier-accounts*.test.ts`, `apps/web/e2e/carrier-accounts*.spec.ts`, `apps/web/package.json`, `docs/product-spec/evidence/FEAT-CAR-02/**`, this Work Item and its register row.

## Business rules and edge cases

- Derive tenant/shop from current authenticated membership. On GET filter by tenant and effective account/warehouse/branch grants before projection, pagination or counts. On POST authorize the target scope before validating tenant-owned IDs or reading/writing secrets. A foreign ID yields no existence oracle. An Ops manager needs an applicable delegation. Ship Dễ support needs shop consent, purpose, scope and an unexpired grant for OBSERVE. Support cannot grant ACTION. Reject revoked, expired and setup-only sessions under the existing guards.
- Distinct aliases of the same carrier may coexist in one tenant. A second tenant may use the same alias. Enforce DBML's tenant + canonical carrier + alias uniqueness in the database, including concurrent creates. On an alias collision return a scoped conflict and leave the original credential intact. A true replay returns its original committed result, while a changed payload under the same key conflicts.
- Accept documented, server-validated credential shapes only. Apply input bounds and allowlisted fields, protect values in transit and at rest, and scrub nested validation errors. Record only safe actor, scope/resource ID, time, action, outcome and correlation in immutable audit. Audit denied sensitive actions without persisting the submitted body. GET, errors, logs, audit, queue payloads and browser persistence must omit credentials, token suffixes, vault references and unneeded external identifiers.
- Distinguish a local validation, vault or queue failure from carrier rejection. If no durable write succeeded, no success is shown. If acknowledgement was lost, recover the original command before another write. A saved, queued, failed or confirmation-required account cannot imply verified capability, a healthy connection, successful serviceability or a completed onboarding step.
- GHN/GHTK public evidence describes interfaces only. Resolve sandbox and production separately. Viettel Post and J&T stay confirmation-required with documented manual/file guidance. Do not collect guessed partner credentials or enable production actions.

## In scope and API, event and data impact

`GET /api/v1/carrier-accounts` returns a typed, scoped account summary list in `data` with correlation metadata. Show account ID, canonical carrier, alias, permitted scope, environment and requested profile. Health, last successful call, credential expiry/rotation and capability evidence must reflect known data or an explicit unknown. Use a field whitelist without fetching secret material.

`POST /api/v1/carrier-accounts` accepts CarrierAccountInput (carrier_code, alias, permission_profile, write-only credential) plus approved D3/D4 fields. Under D1's recommended option, 202 returns command_id, resource_id, PENDING and correlation_id only after the test request is durable. Keep command and account states distinct. Test jobs address the tenant, account and version by ID and resolve secrets only inside the privileged boundary. Exercise the real writer and a deterministic test consumer. Use canonical 400 VALIDATION_ERROR, session 401, scoped 403 FORBIDDEN and 409 conflict/replay envelopes. Return a sanitized retry/recovery instruction for local infrastructure failure.

### Out of scope

CAR-03 profile management, CAR-04 live authentication, test endpoint and discovery, CAR-05 rotation/revocation/expiry handling, CAR-06 capability registry, CAR-07 health polling, CAR-08 failure isolation and CAR-09 manual/file processing. No carrier-side signup, shipping command, rates, settlement, external credential use or production activation.

## UI states

On SCR-CAR-01 keep the Accounts and Catalog tabs and catalog deep links. Present loading, empty with permitted Connect action, field-level validation, distinct forbidden/session-expired guidance, and sanitized recoverable errors with correlation ID. Partial rows show unverified or partner-confirmation-required evidence. On a committed connect, announce the actual saved/queued state, refetch and show the alias after reload. Recover a lost acknowledgement without a second account. Retain safe form fields after errors, clear secrets on completion/dismissal and exclude them from storage, URL and telemetry. Use Vietnamese copy, labelled inputs, focus return, keyboard operation and readable narrow-screen scope/status.

## WHERE (key files)

Slice A1 implementation:

- `apps/api/src/carrier-accounts/carrier-accounts.controller.ts:53` — guarded GET (connect permission, paging) and `:68` POST 202 with Idempotency-Key.
- `apps/api/src/carrier-accounts/carrier-accounts.service.ts:82` — connect: tenant lock, `lockAndAuthorizeActor`, prior command replay at `:99` before the D1 availability check at `:102`, outcome-unknown failure at `:124`; list on one RepeatableRead snapshot at `:37`, permissions read on that client at `:46`.
- `apps/api/src/carrier-accounts/carrier-account-scope.ts:20` — live grants (D2, PLATFORM_ADMIN denied), row filter `:43`, target authorization `:57`.
- `apps/api/src/carrier-accounts/carrier-account-store.ts:23` — prior command lookup, `:31` replay or IDEMPOTENCY_CONFLICT; `createAccount` writes account, sealed version, test request and audit atomically.
- `apps/api/src/carrier-accounts/carrier-account-input.ts:42` — D11 missing-field listing, then GHN OBSERVE input with D3 shop ID and D4 environment/scope.
- `apps/api/src/carrier-accounts/carrier-vault.ts:29` — AES-GCM seal with a dedicated key bound to tenant, account and version; keyed request fingerprint `:25`.
- `apps/api/src/carrier-accounts/verification-queue.ts:10` — durable, secret-free test request; `carrier-accounts.module.ts:19` keeps D1 closed until CAR-04 ships a consumer.
- `apps/api/src/carrier-accounts/carrier-accounts-exception.filter.ts:11` — errors carry `meta.correlation_id`.
- `prisma/schema.prisma:586`, `prisma/migrations/20261202130000_feat_car_02_accounts/migration.sql` — additive columns, credential versions and test requests.
- `docs/product-spec/contracts/openapi.yaml:2049` — listCarrierAccounts and connectCarrierAccount.

Slice A2a implementation:

- `apps/api/src/carrier-accounts/carrier-account-input.ts:51` — partner-only carriers; `:66` connectRequest answers partners before D11; `:94` GHN/GHTK input with the D3 reference rule at `:106`; `:121` credential check (D17).
- `apps/api/src/carrier-accounts/carrier-account-scope.ts:27` — session re-read with the inactivity limit (D17); ACTION connect reuses CAR-03 `profileScope` (`carrier-profile-authority.ts`) and fresh MFA (`isMfaAssuranceFresh`).
- `apps/api/src/carrier-accounts/carrier-accounts.service.ts:57` — session re-read on the list snapshot, `:50` logged list failure; `:107` one retry on a race; `:122` RepeatableRead connect with the partner check, CAR-03 ACTION authority + fresh MFA check, and credential checked after authorization; 409 PARTNER_CONFIRMATION_REQUIRED.
- `apps/api/src/carrier-accounts/carrier-accounts-exception.filter.ts:73` — catch-all filter, strict pass-through at `:49`, rebuilt field errors at `:36`, UUID-only log correlation at `:12`.
- `apps/api/src/body-parsers.ts` and `apps/api/src/addresses/address-body-parser.ts` — route-scoped JSON reader for connect.
- `apps/web/src/app/api/carrier-accounts/route.ts` — retired prototype route (AC-12).
- `docs/product-spec/contracts/openapi.yaml` list (inline page, no-store, 400) and connect (413, partners, ACTION); CarrierAccountInput with one variant per carrier.

Slice A2b implementation:

- `prisma/migrations/20261205140000_feat_car_02_a2b_legacy_accounts/migration.sql` — D21: legacy status kept in `legacy_status` then set to DRAFT once; unique (merchant, carrier, alias) created before the (merchant, label) key is dropped.
- `prisma/schema.prisma` CarrierAccount — `legacy_status` and `@@unique([merchant_id, carrier_code, label])`; `infra/docker/seed.ts` upserts on the new key and seeds legacy rows as DRAFT.
- `apps/api/src/carrier-accounts/carrier-account-store.ts` — the alias check is per carrier (D21).
- `apps/api/src/carrier-accounts/verified-connection.ts` — D22 evidence query, tenant-scoped, reset-epoch aware and bound to the current credential version.
- `apps/api/src/onboarding/onboarding.service.ts` — step 4 uses that evidence for automatic evaluation and refuses explicit completion without it.

Slice B implementation:

- `apps/web/src/features/carriers/accounts/CarrierAccountsPanel.tsx` — Accounts tab: loading, empty, list (scope, profile, environment, status, unverified evidence), distinct error/forbidden/expired states, Connect button (B3), queued announcement and refetch.
- `apps/web/src/features/carriers/accounts/ConnectAccountDialog.tsx` — labelled GHN OBSERVE form, field errors, failure copy with correlation ID, key retention for unknown outcomes (B4), secret lifetime (B5), focus trap and return through the catalog's `useDialogFocus`.
- `apps/web/src/features/carriers/accounts/api.ts` — list and connect client; every failure is reduced to a kind plus a safe correlation ID.
- `apps/web/src/features/carriers/accounts/form.ts` — client validation mirroring the A1 input rules, request body (B2) and labels.
- `apps/web/src/app/settings/carriers/page.tsx` — mounts the panel after session hydration; the catalog deep link pushes `?tab=catalog&carrier=GHN`.

Planning anchors:

- `docs/product-spec/contracts/openapi.yaml:2002` — existing GET, POST/202 and adjacent test command.
- `prisma/schema.prisma:556` — CarrierAccount, legacy credential, default state and uniqueness.
- `apps/api/src/carrier-catalog/carrier-catalog.controller.ts:29` — Nest session and permission guard pattern. Use account-specific grants.
- `apps/api/src/onboarding/onboarding.service.ts:151` — account-existence query feeding step 4.
- `apps/web/src/app/settings/carriers/page.tsx:63` — existing Accounts tab's versioned API client.
- `apps/web/src/app/api/carrier-accounts/route.ts:5` — global prototype GET and adjacent simulated POST.

## Acceptance matrix

Each row is one named executable test (parameterized examples share that test). IDs are local to this Work Item. AC-01–05 are implemented by Slice A1 in `apps/api/src/carrier-accounts/carrier-accounts.supertest.spec.ts:137`–`:252` and `carrier-accounts.service.unit.spec.ts:67`–`:73`; `:101` covers only the D11 missing-field part of AC-07. Slice A2a covers AC-06, AC-07, AC-08 and AC-12 in `carrier-accounts-contract.supertest.spec.ts`, `carrier-accounts.service.unit.spec.ts` and `apps/web/src/tests/carrier-accounts-legacy.test.ts`. Slice A2b covers AC-09, AC-10 and AC-11 in `carrier-accounts-a2b.supertest.spec.ts`, `connect-policy.unit.spec.ts`, `legacy-accounts.unit.spec.ts` and `onboarding-carrier-evidence.unit.spec.ts`. Slice B covers AC-13–14 with stubbed transport in `apps/web/e2e/carrier-accounts.interactions.spec.ts`, `carrier-accounts-recovery.interactions.spec.ts` and `apps/web/src/tests/carrier-accounts.test.ts`; the whole journey with live API/DB remains open (Slice B limit L1). B2 screenshots and scope interactions are recorded below. D1–D4 rows follow the adopted recommendations.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-02-01 | Owner POSTs two GHN OBSERVE accounts with different aliases, then GETs after restart | Two stable IDs and separate vault versions in the shop. Each 202 matches a durable pending test request. Neither account is ACTIVE. | integration, HTTP + DB + queue |
| AC-CAR-02-02 | Another tenant lists accounts, a user targets a foreign shop, and denied or expired sessions call GET/POST | Scoped GET omits foreign rows/counts. Denied operations return 403, invalid sessions 401. Denials create no credential or test request. | integration, two tenants |
| AC-CAR-02-03 | Submit synthetic credentials on successful, invalid and denied requests and inspect storage and outputs | Valid secret round-trips only through the authorized vault. Account data holds refs. No value or suffix in responses, audit, logs or queue. Success and denial have safe audit context. | integration, vault and captured sinks |
| AC-CAR-02-04 | Race distinct requests for one alias, replay the winner after a lost response, then reuse its key with changed input | One account/version/job. Duplicate alias conflicts, exact replay returns the original IDs, changed intent conflicts. The same alias in another tenant succeeds. | integration, concurrent transactions |
| AC-CAR-02-05 | Inject vault, DB or queue failure on connect and restart recovery | No false 202 or usable partial account. Staged material is recovered or cleaned idempotently. Redacted failure and correlation ID identify the next action. | integration, fault injection |
| AC-CAR-02-06 | Exercise D2 roles, delegated scopes, revoked grants, expired support and ACTION input | Only the approved metadata audience sees in-scope rows. Observe and action grants follow the matrix. Support cannot grant ACTION. Requested profile alone grants no capability. | integration, authorization table |
| AC-CAR-02-07 | Submit GHN/GHTK forms, missing/extra fields, foreign warehouse or missing environment | D3/D4 contract enforced. Invalid input has safe field errors. Tenant scope cannot widen. Persist the approved reference and environment without a default production guess. | integration, schema and DB |
| AC-CAR-02-08 | Use canonical codes, legacy aliases, an unknown code and an unconfirmed partner | Normalize VTP/JT_EXPRESS. Reject unknown code. Partner outcome is confirmation-required with manual guidance and no credential capture, test dispatch or live capability. | integration, carrier table |
| AC-CAR-02-09 | Connect with test service unavailable or deliver a durable request to a test consumer | D1 policy holds. Under the recommendation, disabled service accepts no connect. Enabled service hands off tenant/account/version once per command identity. No provider success is inferred. | integration, worker contract |
| AC-CAR-02-10 | Migrate legacy rows with dependent IDs, ambiguous status or fixture credentials, then rerun | IDs and relations survive. Only validated secret versions are usable. Legacy tier/status cannot create verified evidence. Duplicate alias constraint uses tenant and carrier. | integration, migration fixture |
| AC-CAR-02-11 | Open/complete onboarding with only a new untested account, then supply verified fixture evidence | Automatic and explicit completion require the scoped verification evidence. Respect reset epoch. Queued account and stale client completion cannot unlock the test-order step. | integration, onboarding API |
| AC-CAR-02-12 | Submit supported or legacy tier-toggle requests to the old Next route | Removed route or authenticated forwarding per D8. No global listing, memory mutation, tier escalation or simulated successful connection. | integration, legacy HTTP entry |
| AC-CAR-02-13 | Owner connects two accounts from Settings and reloads, then opens Catalog | Accessible Vietnamese form submits to versioned API, announces queued state and reloads both aliases. Secret is absent from browser storage and URL. Catalog deep link works. | e2e, real web/API/DB |
| AC-CAR-02-14 | Render loading, empty, invalid, forbidden, expired, partial and failed/unknown acknowledgement cases | User sees the scope, evidence and permitted recovery action. Safe retry preserves alias and avoids duplicate submission. Keyboard and mobile users can complete recovery. | e2e, state table and screenshots |

## Slice plan and task breakdown

1. **A1 — Owner connects and lists two GHN OBSERVE accounts through HTTP (AC-01–05).** One small end-to-end API path: guarded Nest POST/GET → application service → Prisma account, isolated vault version, safe audit and durable test request → projected list after restart. Use one authorized shop/environment and the existing canonical carrier. Budget **400–600 production lines**: roughly 90 for routes/DTOs, 120 for connect/list and replay, 150 for storage/vault/queue and schema, 90 for scope/audit/contract wiring. Keep new production files at about 300 lines maximum. Limit changes in existing large schema/contract files to focused hunks. Tests and generated contracts are outside the estimate.
   - [x] T01 Write five independently named Supertest cases, one per A1 AC. Run against the base with isolated Postgres and synthetic credentials. Record the first failing assertion for each.
   - [x] T02 Add the minimum additive schema, vault and test-queue boundary needed by those cases. Implement the guarded POST/GET and safe projection, then rerun the same five tests. The test consumer witnesses handoff only. Keep A1 internal until the legacy and UI paths are safe.
2. **A2 — Complete the account contract and migrate existing consumers (AC-06–12).** Split by D12: A2a (#779) takes AC-06–08 and AC-12; A2b (#938, merged) takes AC-09–11 (D20–D22, budget about 150 production lines: migration and schema 40, seed 10, store 2, evidence query 40, onboarding 30).
   - **A2a — contract and legacy route (AC-06, AC-07, AC-08, AC-12).**
     - [x] T03a Write failing authorization, provider and partner tests and the legacy-route regression. Use independent tenants and one same-tenant actor with narrower scopes.
     - [x] T04a Implement D2–D4, D13–D19 and D23: ACTION authorization (reusing CAR-03 policy and fresh MFA), GHTK input, alias normalization, partner outcome, legacy-route closure. Regenerate contracts.
   - **A2b — consumers and migration (AC-09, AC-10, AC-11).**
     - [x] T03b Write failing queue-consumer, migration and onboarding regressions.
     - [x] T04b Implement the test-request consumer contract, the compatibility migration with the tenant + carrier + alias constraint, and truthful onboarding. Rehearse forward recovery with existing dependent rows.
3. **B — Shop workflow on SCR-CAR-01 (AC-13–14).**
   - [x] T05 Write the browser journey and recovery/state tests with stubbed transport. The real-API journey is not yet written (limit L1).
   - [x] T06 Implement the scoped connect form and account list. Verify reload, navigation, keyboard, focus, responsive layout and secret handling. Screenshots are not attached (limit L2).
   - [ ] T07 Run the verification gates and record one result per AC. Claude reviews the exact implementation head. A1 alone cannot close the feature.

These are implementation checkpoints within one vertical feature. The template's ~400 changed-line PR target is advisory. If a checkpoint needs independently shipped prerequisites to stay reviewable, Claude must scope and register them before authoring. This plan creates no successor rows or branches.

## Constitution check

- [ ] Server filters tenant, shop, warehouse and account scope on all reads/writes. Permission and delegation are rechecked at submission.
- [ ] Immutable audit records safe metadata. Restricted values are confined to the vault. Production key absence fails closed.
- [ ] This path handles no VND amounts. No external create/cancel/redelivery/claim is issued. Any later such command is subject to DEC-005.
- [ ] Record causal RED then GREEN for each named AC. Controlled queue/transport evidence stays labelled as a fixture.

## Verify & RED

Planned first executable after T01 creates the suite, from the repository root:

```text
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-accounts/carrier-accounts.supertest.spec.ts
```

Boot the real Nest module and isolated persisted stores. Under AC-CAR-02-01 expect the base POST to return 404 where the test expects 202. Record actual assertions, not a missing file, package or DB connection as RED. For a negative case already satisfied by a missing route, first establish its authorized positive control, then show the specific authorization, persistence, masking or rollback assertion failing. Capture failures before the relevant behavior is added, rerun the same cases for GREEN, and report per-AC results. No implementation RED/GREEN has been run during planning.

Slice A1 receipts (2026-12-02, private PostgreSQL 16.8 and Redis 7.4.2 containers, synthetic credentials, `DATABASE_URL` injected):

- RED, before the controller and service existed (module wired with vault and queue only): `tsx --test src/carrier-accounts/carrier-accounts.supertest.spec.ts` → pass 0, fail 5. AC-01 `expected 202 "Accepted", got 404`; AC-02 and AC-03 the same on the positive control POST; AC-04 `actual [404, 404]` vs `[202, 409]`; AC-05 `expected 503, got 404`.
- RED, unit: `carrier-vault.unit.spec.ts` with the version key bound to the tenant only → `AssertionError: Missing expected exception` (ciphertext opened under another account/version).
- GREEN: the same Supertest → pass 5, fail 0; the vault unit spec → pass 1, fail 0.
- Queue evidence: the test overrides the availability provider and reads `carrier_test_requests` directly. That proves the durable, secret-free enqueue, not a consumer; no consumer is implemented and the deployed connect path stays 503 until CAR-04.
- Review round 1 (Codex CHANGES_REQUIRED on `b77b3a4a`). RED: `carrier-accounts.service.unit.spec.ts` → pass 0, fail 3. The list read outside the transaction (root client refused → 503); the default providers with no `CARRIER_VAULT_KEY` returned generic SERVICE_UNAVAILABLE instead of CARRIER_VERIFICATION_UNAVAILABLE; an older client got only `['Idempotency-Key']` instead of all four missing names. Supertest AC-05 lost acknowledgement, run with the old copy in place: `actual 'Chưa lưu được kết nối, không có thay đổi nào được ghi'` vs the outcome-unknown copy. GREEN: unit spec pass 3, fail 0; Supertest pass 5, fail 0, with the same-key retry after the lost acknowledgement returning the committed account and one account/version/request.

Slice A2a receipts (2026-12-02, no database: Supertests are written but not run locally, per the writer rules):

- RED, unit, with the A2a test file against the A1 production files (`git stash` of input, scope, store and service): `tsx --test src/carrier-accounts/carrier-accounts.service.unit.spec.ts` → pass 2, fail 5. AC-02 list calls `['tx:RepeatableRead', 'permissions', 'grants', 'rows']` without `'session'`; AC-06 ACTION got 400 VALIDATION_ERROR instead of 403; AC-07 GHTK got 400 on `carrier_code`; AC-08 VTP did not return 409 PARTNER_CONFIRMATION_REQUIRED; AC-04 the P2002 race became 503 SERVICE_UNAVAILABLE instead of a retried 202.
- RED, web, against the prototype route: `tsx src/tests/carrier-accounts-legacy.test.ts` → `AssertionError: 200 !== 410` on GET.
- GREEN: the unit spec → pass 7, fail 0; with the vault, address and carrier-health unit specs → pass 16, fail 0; the web test → pass.
- Not run: `carrier-accounts-contract.supertest.spec.ts` (AC-06–08) and the A1 Supertest after the RepeatableRead change. They run in the isolated Docker gate.

Merge review round (2026-12-03, Codex/Claude CHANGES_REQUIRED on merge head `1238a57a`): P1, after main's CAR-04 A2 consumer the connect gate was carrier-blind, so a GHTK connect got 202 and stayed TESTING forever (the consumer claims GHN only). Fixed by D18.

- RED, unit, new test with the production fix stashed (service, module, consumer, queue): `tsx --test --test-name-pattern="GHTK connect is 503" src/carrier-accounts/carrier-accounts.service.unit.spec.ts` → fail, `assert.rejects` resolved (`actual: undefined`): the GHTK connect was accepted under the ready GHN consumer.
- GREEN: `carrier-accounts.service.unit.spec.ts` + `connect-consumer.unit.spec.ts` → pass 17, fail 0 (AC-CAR-02-05 GHTK 503 with no writes vs GHN accepted TESTING with a queued request under the same consumer; AC-CAR-04-08 factory false for GHTK). `tsgo --noEmit` (apps/api) clean; oxlint and biome format clean on the touched files. Supertest availability overrides take `(carrier, environment)`; they run in CI.
Merge review round 2 (2026-12-04, review CHANGES_REQUIRED on merge head `c2787d7b`): P1, the A2 fingerprint added carrier_code and permission_profile, so a GHN OBSERVE command main had accepted answered 409 IDEMPOTENCY_CONFLICT on an identical retry. Fixed by D19.

- RED, unit, new test with the production fix stashed (input, store, service): `bun test --test-name-pattern D19 src/carrier-accounts/carrier-accounts.service.unit.spec.ts` (local preload that drops decorator metadata; no Node locally) → fail, 409 IDEMPOTENCY_CONFLICT on the identical retry of an A1-fingerprinted row.
- GREEN: the unit spec → pass 10, fail 0 (A1 row with a decomposed, space-padded alias + identical retry → original command and account IDs, no writes; changed token or ACTION profile → 409, no writes). `tsgo --noEmit` (apps/api) has no carrier-accounts errors; biome format and lint clean on the touched files. Supertests run in CI.
Merge review round 3 (2026-12-04, review CHANGES_REQUIRED on `2ae9b9e6`): P1, an A1-valid alias that NFC expands past 128 code points got 400 before the replay lookup. Fixed under D19.

- RED, unit, new test with input and service stashed: `bun test --test-name-pattern "NFC expands"` → fail, 400 VALIDATION_ERROR instead of the replay.
- GREEN: the unit spec → pass 11, fail 0 (65 × U+0344 with a stored A1 fingerprint → original IDs, no writes; no stored command → 400 on `alias`, no writes; ACTION with that alias → 400). `tsgo --noEmit` has no carrier-accounts errors; biome format and lint clean.
- Review round N+1 on the fix head: pending.

Merge & Operator Decision 2026-12-05 receipts (D23, `.worktrees/20261205-pr779-delivery`, bun 1.4.5, no local database):

- Base merge: merged `origin/main` (`2ecd8bd64`, then `e266bcd6a`, preserving A1, B, A2b #938, CAR-03 A2/CMD/B and CAR-04 A2). Fixed per-carrier alias lookup in `carrier-account-store.ts` (`carrier_code: intent.carrier_code` for D21) and `legacy-accounts.unit.spec.ts` (`SealIntent`).
- RED, unit, new D23 tests against the unpatched merged service (`c5e900172`): `bun test ./src/carrier-accounts/carrier-accounts.service.unit.spec.ts` → 11 pass, 2 fail (`RED_EXIT=1`): (1) `AC-CAR-02-06 (D23) ACTION connect rejects missing permission and non-CAR-03 roles before writes` failed with `AssertionError: Missing expected rejection` (non-CAR-03 role `WAREHOUSE` with `customRoleId` was accepted); (2) `AC-CAR-02-06 (D23) ACTION connect rejects missing or stale MFA before any write` failed with `AssertionError: Missing expected rejection` (built-in `OWNER` with `PASSWORD` assurance was accepted). Positive control (`fresh authorized OWNER and delegated OPS_CSKH; OBSERVE and unconfigured stay truthful`) passed.
- GREEN, unit, after wiring `profileScope` and `isMfaAssuranceFresh` in `CarrierAccountsService.connectOnce`: `bun test ./src/carrier-accounts/carrier-accounts.service.unit.spec.ts ./src/carrier-accounts/connect-consumer.unit.spec.ts ./src/carrier-accounts/connect-policy.unit.spec.ts ./src/carrier-accounts/carrier-profile-authority.unit.spec.ts ./src/carrier-accounts/carrier-profile.unit.spec.ts ./src/carrier-accounts/legacy-accounts.unit.spec.ts ./src/carrier-accounts/carrier-vault.unit.spec.ts ./src/onboarding/onboarding-carrier-evidence.unit.spec.ts` → 27 pass, 0 fail (`13/13` in `carrier-accounts.service.unit.spec.ts`, plus CAR-04, CAR-03, A2b legacy and onboarding evidence specs); `apps/web`: `bun src/tests/carrier-accounts-legacy.test.ts` → pass.
- Not run locally: `carrier-accounts-contract.supertest.spec.ts` (updated with D23 HTTP + Postgres assertions for fresh/stale MFA, OWNER, delegated OPS_CSKH, and non-CAR-03 `WAREHOUSE` role) and `carrier-accounts.supertest.spec.ts` / `carrier-accounts-a2b.supertest.spec.ts`; they require PostgreSQL and run in CI via `apps/api/test-manifest/160-carrier-accounts.txt`, `370-carrier-accounts-contract.txt` and `1740-carrier-accounts-a2b.txt`.

Slice B receipts (2026-12-02, `.worktrees/car02-b`, stubbed transport only, no API or database):

- RED: with the dialog also clearing the Idempotency-Key after an unknown outcome, `pnpm --filter @shipde/web exec playwright test -c playwright.interactions.config.ts e2e/carrier-accounts.interactions.spec.ts` → 4 passed, 1 failed: "AC-CAR-02-14 lost ack replays one command" at `expect(keys[2]).toBe(keys[1])`, which received a fresh key. Restored.
- GREEN: `pnpm --filter @shipde/web test:interactions` → 22 passed, 0 failed, 0 skipped (17 catalog, 5 accounts). `tsx src/tests/carrier-accounts.test.ts` → all assertions passed.
- The catalog interaction test "accounts expose no unfinished operations" now expects exactly one Connect button and still no test or edit action. The live catalog spec (skipped unless `SHIPDE_LIVE_CATALOG=1`) checks only that test and edit actions are absent.
- Review round 1 (Codex FAIL on `66594022`, 9 findings). RED, the round-1 UI under the new specs: 6 of 9 accounts tests failed (frozen replay, dismissed request, invalid 200 and 404, replay 401, repeat catalog link, sign-out). The 360px test runs on the compiled app stylesheet with the recovery state open; a 480px dialog fails it at `toBeInViewport`. GREEN: `test:interactions` → 26 passed, 0 failed, 0 skipped (17 catalog, 9 accounts). The catalog spec's account fixture now carries the A1 fields and `meta`.
- Review round 2 (Codex FAIL on `27def369`, 5 findings). RED, the round-2 UI under the new assertions: unit test fails on the 200/`meta: {}`/`FAILED` acknowledgements and the malformed rows; 3 of 9 accounts e2e tests fail (settle after tab switch, malformed list row, reload after Accounts). Mutations: message keyed only on replay → the fresh-key 409 assertion fails; status check removed → the 200 acknowledgement assertion fails. GREEN: `test:interactions` → 26 passed, 0 failed, 0 skipped.
- Merge review (cross-family CHANGES_REQUIRED on `89658af7`, merge of main `1c55e94d`, 1 P1). Main's FEAT-CAR-04 B decision 8 needs the re-read after a connection test to be silent: a failed refresh keeps the old list. The merged panel passed its normal `load` to `onSettled`, so a failed GET replaced every row with the error alert and dropped the test result and the 30 s cooldown. Fix: the pure `settleList(prev, result, { silent })` in `form.ts` keeps the ready rows on a failed silent refresh, and the panel passes `onSettled={refreshSilently}`; the initial load, Retry and post-connect reloads still show the failure. RED, with `settleList` ignoring `silent`: `tsx src/tests/carrier-accounts.test.ts` → AssertionError at the 503 silent-refresh assertion (rows replaced by `failed`). GREEN: all assertions passed (503, 500, 401, 403 keep the rows silently; a normal load fails; a first load fails; a successful refresh replaces the list). Round N+1 review: pending.

Slice A2b receipts (2026-12-04, `.worktrees/car02a2b`, bun 1.4.5, no database):

- RED: with `onboarding.service.ts` and `carrier-account-store.ts` restored to base `1b380748`, `bun test ./src/onboarding/onboarding-carrier-evidence.unit.spec.ts` → 0 pass, 1 fail (a stale stored completion with only a queued account showed step 4 COMPLETED); `bun test ./src/carrier-accounts/legacy-accounts.unit.spec.ts` → 0 pass, 1 fail (alias lookup without `carrier_code`). Restored.
- GREEN: `connect-policy.unit.spec.ts` 1/1, `legacy-accounts.unit.spec.ts` 1/1, `onboarding-carrier-evidence.unit.spec.ts` 1/1, `onboarding.unit.spec.ts` 20/20 (its mock now serves D22 evidence), `connect-consumer.unit.spec.ts` 8/8, `carrier-accounts.service.unit.spec.ts` 4/4, `carrier-vault.unit.spec.ts` 1/1. `tsc -p apps/api/tsconfig.json --noEmit` clean.
- Not run locally: `carrier-accounts-a2b.supertest.spec.ts` (AC-09 closed/open connect and one handoff, AC-10 migration applied twice on live rows inside a rolled-back transaction plus the per-carrier key, AC-11 onboarding over HTTP) and the updated `onboarding.supertest.spec.ts`; both need PostgreSQL and run in CI through `apps/api/test-manifest/1740-carrier-accounts-a2b.txt` and `080-onboarding.txt`.

Slice B limits:

- L1 — AC-13 partial live proof (2026-12-06): Chromium drove whole-shop and warehouse OBSERVE connects against native Next, Nest and PostgreSQL. The warehouse response was lost after Nest returned 202. Replaying the exact body and key returned the same command and resource IDs and left precisely two account, credential and test request rows. Synthetic sandbox availability enabled the durable requests without contacting GHN. Deployed carrier verification and the remaining catalog and reload acceptance are separate.
- L2 — B2 has four Chromium screenshots from the compiled Next.js application at 1440 and 390 px showing whole-shop and warehouse scope. The native local capture uses synthetic accounts. The pinned Linux baseline remains separate.
- L3 — B4 explains the available paths. GHTK awaits a verification consumer. Viettel Post and J&T Express await carrier confirmation.
- L4 — The legacy Next route `apps/web/src/app/api/carrier-accounts/route.ts` is unchanged. Its closure is AC-12 in A2; the page does not call it.

Slice B2 verification (2026-12-06). The UI audit, web typecheck, the form assertions and 13 single-worker Chromium interactions passed. Coverage includes selecting the warehouse by keyboard, preventing a submit while its list loads, discarding a response with another merchant, retry and empty states, forbidden lookup, session expiry, and a replay with the same scope and idempotency key. Four reviewed 1440/390 captures from the production build cover whole-shop and warehouse scope. Axe found zero violations in the dialog at both widths. No page errors or horizontal overflow occurred.

### Slice B follow-up — Account pagination

The Accounts tab uses the existing server ordering and 50-row page contract. Previous and next stay available when useful, and a full page permits one more request because the API does not return a total. An empty later page can return to the previous one. A failed request retries the same page. When the active merchant or token changes, the previous list and pending page are discarded. Row refreshes preserve the connection-test result during transient failures and clear rows when access is denied or the session expires.

Verification (2026-12-06): the causal Chromium test expected previous and next controls after receiving 50 accounts and failed because the controls did not exist. The new page transition and retry cases passed in the 35-case single-worker carrier interaction run. The form assertions verify a silent refresh retains rows on 5xx and clears them on 401/403. Four inspected production-build captures at 1440 and 390 px show the first and last pages with synthetic accounts. Axe reported zero violations and neither width had page errors or horizontal overflow.

### Slice B4 — Setup guidance for other carriers

The Accounts tab offers a keyboard-accessible disclosure below the GHN action. It explains that GHTK connection verification is unavailable and that Viettel Post and J&T Express need carrier confirmation. Operators can open the existing catalog detail for each carrier and use manual waybill input or statement files where supported. This entry point collects no credentials and sends no connect request.

Verification (2026-12-06): the new Chromium interaction first failed because the disclosure was missing. All 21 one-worker Chromium cases then passed, including navigation into all three catalog details and the absence of connect requests. Web typecheck and the UI audit passed. Inspected production-build captures at 1440 and 390 px use synthetic accounts and show zero axe violations, page errors or horizontal overflow.

## Verification commands

Planning checks, from this checkout:

```text
python docs/product-spec/scripts/validate_docs.py
pnpm.cmd test:specs
node tools/ai-brain/validate-work-item.js --wi FEAT-CAR-02 --file docs/product-spec/work-items/FEAT-CAR-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check
```

Planning evidence on this checkout: documentation validation and strict handoff metadata passed. At planning the register and Control both said BACKLOG. The plain pnpm invocation stopped before its script when the package-store SQLite database could not open. Running `bash tools/openspec-check/run.sh` with the cached 1.14.3 validator returned zero gated changes because the new file is uncommitted. Direct strict validation of this Work Item using the same repository renderer and pinned validator passed for all 14 requirements. Product behavior and provider connectivity remain untested at planning.

Author gates from clean implementation checkouts with isolated test services. Run the production-only install separately from the development install. Register the focused tests in their owning scripts. Validate the forward migration against old and new data and run both older consumers and the regenerated account client.

```text
pnpm install --prod --frozen-lockfile
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:migrate
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api test
pnpm --filter @shipde/web exec playwright test e2e/carrier-accounts.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm test:a11y
pnpm test:baseline
pnpm test:brain
pnpm security:secrets
node scripts/ai/check-no-hardcode.mjs
pnpm build
pnpm ai:check
git diff --check
```

### Slice B5 — GHN direct ACTION selection

- SCR-CAR-01 defaults to OBSERVE. Choosing ACTION explains that it requires grant authority and fresh MFA, and that carrier actions stay blocked until verification and capability checks pass.
- POST uses D23's existing backend checks. The browser shows a distinct sign-in recovery state for canonical `MFA_FRESH_AUTH_REQUIRED` and clears the credential. Generic denial still uses the permission error.
- The existing immutable replay includes the selected profile. If a retry needs MFA after an unknown outcome, the UI preserves the warning that the first request may have been saved and directs the shop to check the account list.
- Coverage: AC-CAR-02-06 (ACTION authorization recovery), AC-CAR-02-12 (queue/verification distinction) and AC-CAR-02-13/14 (OBSERVE default, ACTION selection, exact replay and sign-in recovery).

### Follow-up — Show the declared expiry of the current credential

Operator decision 2026-12-07. The carrier-account list returns `credential_expires_at` as a
required nullable timestamp. The API reads the expiry in the same authorized list snapshot.
It returns null for revoked accounts, for accounts without exactly one current version, and
when the current version has no declared expiry. Retired versions and credential contents
stay outside the response. Shipments and bulk shipments share the settings list decoder.
During rolling deployment it accepts omission from an older API replica as untracked and
rejects malformed supplied values.

- Operators check the credential expiry in the Accounts tab before refreshing a token.
- The value stays in the existing credential column and stacks within the existing mobile rows.
- The line uses the existing muted text token and tabular numerals.
- Declared values use Vietnamese local time. Null and older API responses show “Hạn dùng: chưa theo dõi”. The existing loading, empty, error and forbidden states still apply.
- The expiry is read-only. The existing token actions retain their current labels and authorization.

Scope includes the list projection, OpenAPI and generated types, carrier-list decoding and display,
the credential label helper, and linked browser and HTTP fixtures. It adds no endpoint or
migration. Acceptance covers AC-CAR-02-02/03 and AC-CAR-02-13. The existing CAR-05 HTTP suite
checks the CAR-02 list after rotation and revocation.

## Author checklist, review and receipt

- [ ] Record product selections, controller decisions, final scope and base before handoff. Carry the `pnpm ai:check` summary, per-AC results, commands, screenshots, migration/queue evidence and actual limitations into the PR.
- [ ] Record Claude's plan review separately from independent exact-head implementation review and required CI. Review status at drafting is pending.
- [ ] At merge record real READY-to-merge elapsed time, repair rounds, gate time and cleanup disposition. Report tokens only with a receipt.

## Residual limitations

Slice A2a: AC-06–08 HTTP evidence comes from Supertests that were type-checked but not run locally (no local PostgreSQL; CI runs them via `370-carrier-accounts-contract.txt`). SEC-02 support grants are not yet wired into carrier-account connect, so Ship Dễ support (`PLATFORM_ADMIN`) is denied outright and cannot request ACTION. Legacy migration, per-carrier alias uniqueness and truthful onboarding (AC-09–11) are merged in Slice A2b (#938).

Slice A1: connect accepts GHN OBSERVE only. No CAR-04 consumer exists, so the deployed module answers 503 CARRIER_VERIFICATION_UNAVAILABLE for every environment (D1). Tests override availability for sandbox and read the durable request directly; that proves the enqueue, not a consumer. `CARRIER_VAULT_KEY` (64 hex) must be provisioned before any environment is enabled; until then new requests get CARRIER_VERIFICATION_UNAVAILABLE first, and with availability but no key connect fails closed with 503. Legacy rows (no environment) stay out of the list until A2 migrates them.

The operator owns the four open product choices. Claude owns technical review, including legacy migration and queue integration. Live carrier verification, partner confirmation and production vault provisioning have no delivery evidence in this plan. The register row is IN_PROGRESS for Slice A2b.

Slice A2b: AC-09 adds tests only, because the consumer is FEAT-CAR-04's (D20); GHTK, ACTION and partner availability stay with A2a. Legacy credentials are not imported into the vault (D21), so a legacy account becomes usable only after the shop re-enters it through connect. The DB-backed A2b Supertest was written but not run locally (no database); CI runs it. Onboarding now needs a real successful connection test, so a shop whose environment has no consumer configured cannot finish step 4 until one is (D1, D22).

## Carrier capability links (2026-12-09)

Event-audit slice line, allowed path: `apps/web/src/features/carriers/catalog/CarrierCatalogView.tsx` (one optional `onCarriersLoaded` callback that reports the codes of the live catalog list).

"Xem khả năng của GHTK" on the Accounts tab opened `GET /api/v1/carrier-catalog/carriers/:code` for every connected account. The preview's live catalog revision has no carrier rows, so each detail read answered 404. The page now passes the codes the catalog list returned to the Accounts panel, and the panel shows the capability button only for those carriers; while the list is unknown no button is shown. `apps/web/e2e/carrier-accounts.interactions.spec.ts` covers an empty catalog (no capability button) and a catalog that lists GHN and GHTK (only the GHTK button shows). The catalog API and its lookup rules are unchanged.

## Accounts tab visual follow-up (2026-12-10)

- Operator decision, AC-CAR-02-13/14. The Accounts tab puts the permitted GHN connect action in the page header. Other carriers show their setup status and published catalog links immediately, with keyboard-accessible manual guidance. The responsive account table groups existing operations under one button per account. Search, environment and status counts apply to the current server page of up to 50 rows.
- Warehouse scope is labelled “Kho được chỉ định” because the list returns only a warehouse ID. Credential expiry stays visible in Vietnamese local time. Sanitized support references remain available under “Chi tiết kỹ thuật”. The integrations shortcut uses the existing legacy destination and preserves catalog deep links.
- Additional allowed paths: `apps/web/src/app/settings/route.ts`, `apps/web/src/components/ui/FilterBar.tsx` (chips for status tabs and Enter-only search), `apps/web/e2e/carrier-accounts-fixtures.ts` and the existing `carrier-health`, `carrier-permission-profile` and `carrier-webhook-secret` interaction specs under `apps/web/e2e/`. Catalog content belongs to FEAT-CAR-01.
- AC-CAR-02-14 verification: Chromium reproduced premature filtering on Tab and focus returning to the wrong button after Escape. Both keyboard checks now pass. The 1440 px table and 390 px stacked rows pass axe and overflow checks.

- PR #1497 follow-up, AC-CAR-02-13/14: the account badge is the only account-status label. Clearing either from the filter bar or the no-results action resets applied filters and the unsubmitted search text, keeps the filter form mounted, and returns keyboard focus to the account-name search. Search still applies only on Enter. The carrier-account interaction spec covers both clear actions and the verified account state.

UI follow-up (2026-12-11): the owner found the "Kết nối tài khoản GHN" dialog hard to read (long single column, stray scope buttons, bare radio lists, error under the fold). It is now a wider dialog with a carrier badge, scope and carrier chips with inline actions, radio cards for permission and environment (production in a warning tone), side-by-side shop code and token, the notice directly under the header, and a fixed footer. Accessible names, field ids, validation, payload, MFA and retry behaviour are unchanged; the carrier account interaction suites (29 tests) pass unchanged.
