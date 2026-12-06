# FEAT-COM-07 — See who changed a business record and what changed

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-COM-07` |
| Feature ID | `FEAT-COM-07` |
| Status | `IN_PROGRESS` |
| Delivery order | 26, S01, Shared platform |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Proposed first consumer uses merged `FEAT-AUTH-06`, `FEAT-RBAC-01`, `FEAT-RBAC-02` and `FEAT-ORG-02`. |
| Assigned author | `CODEX` |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. History can expose another tenant's operations, an employee's identity or sensitive values that have since been removed from the record. |
| Allowed paths | A1 API, tests and contracts listed under Author boundary and scope, this Work Item and its delivery register row. |
| Reviewer | Claude, independent plan review and fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-com-07-b` |
| Implementation checkout | Slice B: `.worktrees/com07-b` on main `8ac82829`. Slice A1: `.worktrees/com07-a1` on plan `f118a61a7339390d938bca457a3d380db774ed51`, stacked on main `daf651a95565ec0a0b5dae24e87acc44b42473df`. |
| Pull Request | Slice A1 #710 (merged, branch `feat/feat-com-07-a1`). Slice B pending, proposed title `[FEAT-COM-07] Slice B: branch activity history on the branch settings screen`. |

## Business outcome

A shop user investigating a business record can answer four questions from its history. Who acted? When? What changed? Which operation produced the change? The reader gets the evidence captured at the time, within their current access to the record. A branch status change is the proposed first example. A manager investigating a deactivation could see its actor, timestamp, previous and new status, and the correlation ID to give support. [Shared platform catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#2-shared-platform) · [Shared screen contract](../docs/03-ux/SCREEN-SPECIFICATIONS.md#shared-screen-contract)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Baseline, DEC-016 and Change control](../docs/00-control/BASELINE-AND-DECISIONS.md#change-control) | Shared TypeScript contracts. Changes affecting PII or tenant isolation require a recorded decision, impacted requirements, API/data/test updates, regression proof and human approval before merge. |
| [Vision, Who it serves and Boundaries](../docs/01-product/PRODUCT-VISION-SCOPE.md#boundaries) and [actors](../docs/01-product/ACTORS-PERSONAS.md) | Shop owner and operations team need a trustworthy operational record. Tenant boundaries apply to every read. SHIPDE_OPERATOR needs an expiring grant. RECIPIENT has a protected shipment view. |
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-COM-07 specifies actor, time, before/after and correlation ID. FEAT-ADM-03 owns the immutable audit-log browser. FEAT-TRK-04 owns carrier event history and derived shipment state. FEAT-ORG-02 owns branches. |
| [RBAC, capability matrix and Enforcement](../docs/02-business/RBAC-APPROVAL-MATRIX.md#enforcement) | Shop configuration and viewing the immutable audit log have distinct grants. Both are scoped. Support requires consent, purpose and expiry. No COM-07 capability mapping is specified. |
| [Business rules, BR-AUTH-09 and BR-AUTH-19](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md), [use cases](../docs/02-business/USE-CASES.md) and [states](../docs/02-business/STATE-MACHINES.md) | Security events have protected audit evidence. UC-TRK-01 and Shipment describe tracking. There is no dedicated COM-07 rule, use case or state transition. Reading a change never advances a domain state. |
| [Shared screen contract](../docs/03-ux/SCREEN-SPECIFICATIONS.md#shared-screen-contract), [Global interaction capabilities](../docs/03-ux/INFORMATION-ARCHITECTURE.md#global-interaction-capabilities) and [design rules](../docs/03-ux/DESIGN-SYSTEM-UX-RULES.md) | Business-critical records have activity history. Reuse the timeline/event ledger interaction, standard screen states and accessible navigation. SCR-AUDIT-01 is the separate admin surface. |
| [Domain model, Modeling rules](../docs/04-data/DOMAIN-MODEL-ERD.md#modeling-rules), [audit_events](../docs/04-data/schema.dbml), [Data classification](../docs/04-data/DATA-DICTIONARY.md#data-classification) and [Retention](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md#retention) | AuditEvent has tenant, nullable actor, action, resource, required correlation, metadata and UTC event time. Preserve append-only history and existing retention. Business time defaults to Asia/Ho_Chi_Minh. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md#api-conventions), [OpenAPI](../contracts/openapi.yaml) and [retry policy](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#retry-policy) | Session-derived membership, pagination, UTC and canonical errors. OpenAPI has branch detail, no branch activity operation. Safe retry applies to GET. |
| [Security controls and observability](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md), [Feature Definition of Ready](../docs/07-ai-build/DEFINITION-OF-READY-DONE.md#feature-definition-of-ready), [E2E-10 Tenant attack](../docs/08-testing/ACCEPTANCE-AND-E2E.md#e2e-10-tenant-attack) | Mask UI/logs, preserve immutable security events, and audit denied cross-tenant probes without disclosure. Actor and permission must be settled before authoring. |
| [Backlog, Epics and Planning rules](../docs/09-delivery/BACKLOG-DEPENDENCIES.md#epics), [register](../docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv) and [traceability](../docs/00-control/TRACEABILITY.md#initial-traceability) | EPIC-FND supplies organization and identity. The register gives S01 order 26. The backlog names no COM-07 producer list. The read API and connected screen belong to one outcome. Add the agreed traceability row before merge. |

## Preconditions and dependencies

The local register records foundation contracts (#13), sessions (#446), roles (#449), scopes (#459) and branches (#461) as MERGED. The branch update already commits a masked field diff in the same transaction. An address may still occur verbatim in stored JSON. The existing branch detail query enforces membership and branch reach. These are implementation inputs, not authorization to publish the underlying log. Earlier shared-platform backlog rows are outside this operator-selected item.

## Decisions and clarification markers

D1–D3 were adopted by the controller on 2026-12-02 under the Operator's standing authorization, each taking the recommended option, so the matrix below applies as written. If the Operator picks another option, Claude revises the matrix and paths before assignment.

1. **D1 — First records and surface. DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization: the recommendation below is adopted; the Operator may override.** The catalog gives four data points and the screen contract says “business-critical entities.” Neither names the first entity or promises an index of deleted records. Options are a branch detail first delivery, or another explicitly named record/set of records with its producer and screen dependencies. Recommend current branch detail for S01, covering branch create, update, activate and deactivate. Hard-deleted branches remain inaccessible through detail. Product must identify which subsequent entities are required for full rollout. FEAT-ADM-03 and FEAT-TRK-04 keep their separate surfaces.
2. **D2 — Audience and disclosure. DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization: the recommendation below is adopted; the Operator may override.** The matrix defines resource-view and immutable-log grants independently. Options are (a) a curated history for current resource readers or (b) that history only for readers also granted immutable audit access. Recommend (b) for branches. Require existing branch-read authorization, branch scope and `audit:view` together. Recommend an opaque recorded actor ID and a typed diff of `status` and `is_default`; give an action-only summary when other fields change. Alternative disclosure requires a product-approved audience and field list. No source gives permission to publish arbitrary snapshots or look up employee contact details.
3. **D3 — Incomplete historical evidence. DECIDED 2026-12-02 by the controller (Claude) under the Operator's standing authorization: the recommendation below is adopted; the Operator may override.** The catalog requires a correlation ID and DBML requires it on an event. Existing AuditLog permits missing actor and reason and lacks a correlation column. Options are to show legacy entries with explicitly unavailable evidence, or limit the visible window to entries with complete evidence and disclose the coverage limit. Recommend the former. Distinguish create/no prior state, protected changes, and missing evidence. An absent actor alone does not establish a system action. Keep the original events immutable.
4. **D4 — API and persistence. Controller technical decision, recommended.** Add a read-only nested branch collection with an explicit DTO and a bounded keyset query over `AuditLog`. Existing branch writers store `correlation_id:<id>` as the entire reason. Accept only that exact form with an ID passing the existing validator. D3 governs missing/invalid values. Keep the GET request's correlation in response metadata. This first producer can use existing storage without a second ledger, mass backfill, new dependency or migration. Reassess structured event correlation for each further producer.
5. **D5 — Routing, sizing and traceability. Controller technical decision, recommended.** The operator assigns CODEX and Claude review for this checkout. This overrides the template's older author list. Use the strongest cross-family L4 pair. A1's requested 400–600 production lines exceed the template's advisory PR size once tests are counted. Treat A1 and B as ordered review units for the branch pilot. If the complete vertical diff requires a split, the controller scopes and registers independent successor items before authoring. Only the terminal delivery can close the agreed product scope. D1–D3 were adopted on 2026-12-02. Claude owns independent review.

6. **D6 — Slice B delivery and evidence. Writer technical decision (Claude), 2026-12-02.** (a) The history opens from a “Lịch sử hoạt động” button on every branch card, shown to read-only readers too, as a panel below the list; focus moves to its heading and returns to the opener on close. (b) Browser evidence uses the stubbed interaction runner (`apps/web/e2e/branch-activity.interactions.spec.ts`, registered in `apps/web/playwright.interactions.config.ts`) instead of `e2e/branch-activity.spec.ts`, because writers may not start the API or shared services. The unit test is `apps/web/src/tests/branch-activity.test.ts` (no JSX). AC-COM-07-10 was subsequently verified on the compiled application with the live branch endpoints and native PostgreSQL (see the evidence table). (c) The screen never shows server error text: 400 restarts at the first page, 401 hides history and signs in again after `logout()` clears the stored session, 403 and 404 hide history and return to the list, other failures show a generic message with the correlation ID. A response whose envelope does not match the closed A1 schema is treated as unavailable. (d) The panel is keyed on the session token currently stored for the origin (re-read on every render and on `storage` events from other tabs), the branch, each open and each successful list refresh, so a sign-in elsewhere, a reopen or a committed mutation reads history again. In-flight requests are aborted and any answer is dropped unless its session is still the stored one. (e) Round 1 review (Codex, 2026-12-02): the client now validates the closed A1 schemas exactly (UUID ids and actor, full date-time, no extra properties), acts on 401/403/404 before reading the body (the body's correlation ID follows within 2 s), deduplicates within a page, and shows the restart notice only beside a restarted page that arrived.

## Author boundary and scope

Planning authority covers the Work Item and its register row. Conditional implementation paths for the recommended pilot are:

- API and acceptance tests in `apps/api/src/branches/activity/**`, branch wiring in `apps/api/src/branches/branches.controller.ts` and `apps/api/src/branches/branches.module.ts`, lower-case audit `entity_id` on branch writes in `apps/api/src/branches/branches.service.ts`, one additive expression index in `prisma/migrations/20261202140000_feat_com_07_branch_activity_index/` (plan revision 2026-12-02: the no-migration plan could not keep legacy case-insensitive matches indexed), and test registration in `apps/api/package.json`.
- Contracts in `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` and `packages/contracts/src/index.ts`. Trace the accepted feature in `docs/product-spec/docs/00-control/TRACEABILITY.md`. The product owner controls the change-control entry in `docs/product-spec/docs/00-control/BASELINE-AND-DECISIONS.md`.
- Branch UI in `apps/web/src/app/settings/branches/page.tsx`, `apps/web/src/components/BranchManagementView.tsx` and `apps/web/src/features/branch-activity/**`. Tests in `apps/web/src/tests/branch-activity.test.tsx` and `apps/web/e2e/branch-activity.spec.ts`, with registration in `apps/web/package.json`.

In scope are the proposed record read, positive and negative API evidence, compatible contracts, branch screen and recovery. Out of scope are tenant-wide browsing, employee search, exports, changing roles/default grants, public tracking links, financial findings, carrier calls and editing or replaying a historical event. No worker, outbox event, background polling or retention change is needed.

## Business rules and edge cases

- Resolve a live session, its tenant, current grants and current branch scope on every page request. Use the authorized branch to constrain the database query by merchant, entity type, entity ID and approved actions before pagination. Exclude platform rows with null merchant. Recheck scope on retry, including after revocation. Support access requires an active consented grant with matching purpose and scope, otherwise deny.
- Project only captured evidence. Validate the types and permitted values of each disclosed field on both sides of the diff. Ignore free text, IP/hash, arbitrary JSON keys, nested values, tokens, names, address and phone, including previously masked data. Use only a validated opaque actor identifier. Keep distinct events with the same correlation ID.
- A create has no before-state. An update reports only recorded changes. A missing value, protected change and empty event collection must be distinguishable. Do not infer history from current branch state, request time or a newly generated ID. Historical time comes from the stored event.
- A repeated authorized GET is safe. An empty authorized record returns an empty page. Bad pagination returns a validation error. Revoked access, a missing record and a read failure each have a distinct recovery path. Record security denials using sanitized request context outside the displayed branch stream, including the E2E-10 probe.

## API, event and data impact

Proposed under D1–D4: `GET /api/v1/branches/{id}/activity?cursor=…&limit=…`. Return `data.items`, `data.next_cursor` and `meta.correlation_id`. Each item carries event ID, action, recorded actor reference, `occurred_at` (UTC), before/after, event `correlation_id` and explicit availability for partial/redacted fields. Use a closed response schema. Existing branch operation payloads stay compatible. Define error examples and null semantics in OpenAPI, regenerate contract types, and exercise an actual consumer.

Recommend 25 items by default and a maximum of 100, ordered by `created_at DESC, id DESC` with an exclusive two-field continuation. Bind the opaque cursor to the collection and validate it before use. Apply identical authorization predicates on every page. Bound the database read to limit + 1 using the existing indexes. Verify with tied timestamps and a newer concurrent insert.

## WHERE (key files)

- `apps/api/src/branches/branches.service.ts:835` — existing deactivation transaction records the actor, status pair and originating correlation.
- `apps/api/src/branches/branches.controller.ts:88` — activity route under the branch session guards.
- `apps/api/src/branches/activity/activity.service.ts:17` — tenant-qualified live grants, parent and scope checks. Denials commit to a separate security stream.
- `apps/api/src/branches/activity/paging.ts:59` — scoped event query with exclusive microsecond timestamp/UUID continuation.
- `apps/api/src/branches/activity/projection.ts:96` — closed event projection. `packages/config/src/index.ts:538` validates the recorded correlation ID.
- `apps/api/src/branches/activity/activity-error.filter.ts:5` — canonical error and current request correlation.
- `docs/product-spec/contracts/openapi.yaml:1604` — route and errors. `packages/contracts/src/openapi.ts:1920` — generated response used by the API and HTTP spec.
- `prisma/schema.prisma:884` — existing AuditLog and indexes.

## Acceptance matrix

AC IDs are local to this plan. Each ID names one executable test. A1 has nine tests. B and rollout have separate evidence.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-COM-07-01 | A1. An authorized user deactivates a branch through the API, then reads its history with a different request ID. | 200 includes the committed actor ID, UTC event time, ACTIVE → INACTIVE and the originating ID. Metadata contains the GET ID. | integration, HTTP + PostgreSQL |
| AC-COM-07-02 | A1. A caller sends the GET without a valid session. | 401 canonical session error. The response reveals no record or event data. | integration, HTTP |
| AC-COM-07-03 | A1. Readers hold only one required grant, lose branch scope before the next page, or request support access without a current matching grant. | Each denied GET returns 403 FORBIDDEN without entries or a continuation. | integration, table-driven HTTP |
| AC-COM-07-04 | A1. A reader substitutes a foreign branch ID and merchant hint. The database also contains foreign and null-merchant events with the local entity ID. | Foreign and missing ID give the same 404. The probe is audited safely. The local page contains only local branch events. | integration, HTTP + PostgreSQL |
| AC-COM-07-05 | A1. A known action contains address, phone, free text, an unexpected nested value or an invalid actor reference. | The DTO emits only validated actor and diff fields. Synthetic sensitive markers are absent from responses and diagnostics. Protected changes are labeled. | unit, projection and serialization |
| AC-COM-07-06 | A1. Read create and legacy update rows with absent or malformed evidence. | Create identifies no prior state. Missing actor, diff or event correlation is marked unavailable. Raw reason and GET correlation never stand in for historical evidence. | unit, legacy projection |
| AC-COM-07-07 | A1. Authorized reader opens a branch with no qualifying events and repeats the GET. | Both responses are 200 with an empty list and null continuation. The branch and its activity rows are unchanged. | integration, HTTP + PostgreSQL |
| AC-COM-07-08 | A1. Page through tied timestamps and shared correlation IDs while a newer event arrives. | The cursor visits each original event once in descending timestamp/ID order. Refresh can see the new event. | integration, HTTP + PostgreSQL |
| AC-COM-07-09 | A1. Supply a malformed or wrong-collection cursor or an out-of-range page size. | 400 VALIDATION_ERROR with request correlation and no event values. A corrected request succeeds. | integration, table-driven HTTP |
| AC-COM-07-10 | B. An eligible reader opens a branch after an actual status change. | The Vietnamese timeline is keyboard-accessible and displays the recorded actor, local time, change and event correlation from the API. | e2e, browser + live API |
| AC-COM-07-11 | B. Page is loading, empty, partial, missing or forbidden, or the current tenant/branch changes mid-request. | Each state is explicit. Stale responses and cached rows from the previous context cannot appear. | integration, component states |
| AC-COM-07-12 | B. Loading more fails, then the reader retries. | Existing authorized entries stay visible after a transient failure. Recovery retries the same cursor, deduplicates by event ID, and clears history on access loss. | integration, component recovery |

## UI states

Attach the history to the selected branch under settings, accessible to authorized read-only users as well as editors. Label it “Lịch sử hoạt động”. Announce loading, explain an empty result and label unavailable/protected evidence inline. Display event time in the business timezone. Keep the first page usable during a recoverable pagination error, show request correlation for support and provide retry. For invalid continuation, restart at the first page. For 401, prompt sign-in. For 403 or 404, clear stale data and offer return to the branch list. Provide keyboard focus, text status labels and readable narrow-screen diffs.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — One end-to-end API read | One existing branch mutation → committed AuditLog → guarded HTTP read → OpenAPI response. Target 400–600 production lines excluding tests and generated files. Budget roughly 100 lines for routing/authorization, 110 for scoped query/paging, 140 for projection and 100 for the hand-written contract. Keep each new production file at or below about 300 lines. Limit existing large files to wiring. AC-01 through AC-09, one named test per row. |
| B — Connected branch UI | Consume A1 on the real branch screen, including read-only access, accessible states and retry. AC-10 through AC-12. Attach browser evidence of a committed change and screenshots of affected states. |
| Later entity rollout | D1 fixes which other records are required. For each selected entity, identify its merged producer, resource-view policy, safe field list, source correlation and connected screen. Give each approved successor its own scoped matrix before assignment. Branch pilot evidence covers branches only. |

- [ ] T01 — Product owner settles D1–D3. Claude records technical choices and reviews the plan. Reconcile traceability, allowed paths and register before authoring.
- [ ] T02 [P] — Write one failing A1 test per AC, using two synthetic tenants, distinct branch grants, tied event times, a platform row and legacy row shapes. Capture the first causal failure for each test.
- [ ] T03 — Implement the authenticated route, scoped projection and contract. Run the same A1 tests to GREEN and verify the existing branch contracts.
- [ ] T04 [P] — Write the three B tests and observe RED before connecting the screen.
- [ ] T05 — Implement B, rerun its tests, collect state screenshots and run the verification gates below.

## Constitution check

- [ ] Scope the resource and events server-side. Recheck live RBAC and resource reach on every page. Verify isolation and sanitized denial audit.
- [ ] Minimize actor and diff data in API, UI, logs and evidence. Treat stored JSON and old rows as untrusted display input.
- [ ] The read performs no monetary calculation or external carrier operation. VND and reconciliation behavior remain owned by their domain commands.
- [ ] Capture RED then GREEN at the evidence level on each row, and prove the connected journey separately.

## Verify & RED

A1 writer receipt, 2026-12-02. From `apps/api`, both runs used `../../../../apps/api/node_modules/.bin/tsx.cmd --tsconfig tsconfig.json --test src/branches/activity/activity.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-COM-07-05 | `apps/api/src/branches/activity/activity.unit.spec.ts:15` | RED — empty projection `{}` failed the expected DTO assertion. GREEN — typed fields, protected summary and marker checks passed. |
| AC-COM-07-06 | `apps/api/src/branches/activity/activity.unit.spec.ts:53` | RED — create evidence was `undefined`, expected `created`. GREEN — create and legacy assertions passed. |
| AC-COM-07-01–04, 07 | `apps/api/src/branches/activity/activity.supertest.spec.ts` | Private PostgreSQL 16.8 and Redis 7.4.2 (Claude, 2026-12-02): 5/5 pass. |
| AC-COM-07-01 (legacy), 08–09 | `apps/api/src/branches/activity/activity-paging.supertest.spec.ts` | Same run: 4/4 pass, including a mixed-case legacy row and including two events 100 µs apart inside one millisecond whose UUID order is the reverse of their time order. A millisecond cursor would skip one of them. Branch Supertest also passes. |

The unit runner reported 2 failed on RED and 2 passed, 0 skipped on GREEN. An intermediate run could not import the generated Prisma client. The pure projector now validates opaque UUIDs without loading the database module.

The pnpm wrapper stopped before `exec prisma generate` and both contract commands with `ERR_SQLITE_ERROR` opening its dependency store. From the root, `../../node_modules/.bin/tsx.cmd scripts/verify-contracts.ts --generate` and the same command without `--generate` passed. OpenAPI 3.1.0, 78 paths, no generated drift. From `apps/api`, `tsc --noEmit -p ../../packages/contracts/tsconfig.json` passed. API `tsc --noEmit --incremental false` needs installed API package links and a generated Prisma client. The worktree ESLint config could not resolve its shared package. Focused lint passed with the installed checkout's byte-identical config.

Focused Prettier checks passed on the changed TypeScript and package manifest. The full YAML Prettier check also flags the base OpenAPI file. The documentation validator passed (208 Markdown files, 349 register rows), strict Work Item validation matched the branch and IN_PROGRESS status with zero warnings, and `git diff --check` passed. The full API typecheck and repository secret scan remain outstanding for the verification environment.

Indexed read (Claude, private PostgreSQL, 60,000 branch audit rows across 30 shops, a third stored upper-case, `ANALYZE`d). Older branch writers stored the request UUID as typed, so the read keeps `lower(entity_id) = branch`. The additive index `audit_logs_merchant_entity_lower_created_idx (merchant_id, entity_type, lower(entity_id), created_at DESC, id DESC)` serves it: `Index Scan using audit_logs_merchant_entity_lower_created_idx`, no Sort node, 0.075 ms. Audit rows are not modified. Rollout impact: a plain `CREATE INDEX` blocks writes to `audit_logs` while it builds, so on a large production table the Operator applies this migration in a low-traffic window. Branch writes now store the lower-case ID. Mixed-case legacy proof: `activity-paging.supertest.spec.ts` seeds an event whose `entity_id` alternates letter case and reads it on page 2. RED with the interim equality query (`IN (lower, UPPER)`): 1 of 4 failed. GREEN: 4/4.

Reviews: Claude reviewed the Codex (codex-1) implementation and replaced its hand-written role lookup with `RbacService.getActorPermissions` in the same transaction. Codex reviewed that delta and the whole slice at `99fb95fa` (CHANGES_REQUIRED: indexed read, sub-millisecond fixture, traceability), addressed here.

The isolated integration commands are `tsx --tsconfig tsconfig.json --test src/branches/activity/activity.supertest.spec.ts src/branches/activity/activity-paging.supertest.spec.ts` from `apps/api`. Local runs require an injected DATABASE_URL. CI uses the bulk suite's throwaway database fallback.

Slice B writer receipt (Claude, 2026-12-02, D6). Run `pnpm --filter @shipde/web exec tsx src/tests/branch-activity.test.ts` and `pnpm --filter @shipde/web test:interactions --workers=1`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-COM-07-10 | `apps/web/e2e/branch-activity.interactions.spec.ts` (read-only reader test) | Stubbed API: actor, Asia/Ho_Chi_Minh time, ACTIVE → INACTIVE, event and request correlation, unavailable/protected labels, axe clean, focus returns to the opener. Live Chromium (1440 and 390) passed against Nest and native PostgreSQL at main `48f9758e9`: an OWNER committed branch deactivation via the real API, then a scoped reader with both grants and no edit permission opened the history by keyboard. Real branch list and activity responses confirmed the actor, Vietnamese time, ACTIVE to INACTIVE change, and event correlation. Focus returned to the opener. Panel axe and browser page errors were both zero and neither viewport overflowed. |
| AC-COM-07-11 | same file, loading/empty/failure, malformed envelope and late-answer tests; `apps/web/e2e/branch-activity-session.interactions.spec.ts` (another-tab sign-in and sign-out); `apps/web/src/tests/branch-activity.test.ts` | 13/13 branch-activity interaction tests pass, 0 skipped. Unit closed-schema, stalled-denial and status mapping checks pass. |
| AC-COM-07-12 | same file, load-more failure (with a duplicated event in the retried page), invalid continuation, 403/404 and SESSION_INVALID tests; session spec reopen/refresh and failed-restart tests | Same cursor retried, entries deduplicated by ID, history cleared on access loss, session cleared before sign-in, history re-read on reopen and list refresh. |

Round 1 RED was not captured as a separate run: every interaction test starts by clicking the history button, which does not exist on `main`. Round 2 RED at `1b1b25f7`: the another-tab, reopen/refresh, failed-restart and duplicate-in-page interaction tests failed (4 failed, 8 passed); the unit test failed with `expected a failure` on an e-mail `actor_id`. GREEN after the fixes: 12/12 and the unit checks pass.

Round 3 RED at `884ae5ae`: the new another-tab sign-out test (`removeItem('shipde_token')`) failed: the panel stayed on `activity-loading` because the panel received `''` while the stored token was `null`, so the 401 was dropped (1 failed). GREEN: the panel and hook now take the stored token as `string | null`; with no stored session the panel shows `activity-session` without sending a request. 13/13 branch-activity interaction tests pass.

## Verification commands

Planning checks from the repository root:

```sh
python docs/product-spec/scripts/validate_docs.py
pnpm.cmd test:specs
node tools/ai-brain/validate-work-item.js --wi FEAT-COM-07 --file docs/product-spec/work-items/FEAT-COM-07.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check
```

Implementation checks from clean authorized checkouts. Run the production install in its own checkout. Include migration status for the existing isolated test database, the focused suites above, contract generation parity, consumer type checking and the existing branch suite:

```sh
pnpm install --prod --frozen-lockfile
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:migrate:status
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json src/branches/branches.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm test:baseline
pnpm test:brain
pnpm security:secrets
node scripts/ai/check-no-hardcode.mjs
pnpm build
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

Local planning verification at the base SHA above: the documentation validator and strict handoff validator passed. The latter checked metadata against BACKLOG. The pnpm wrapper stopped at its SQLite dependency store. Its underlying OpenSpec script ran from the offline cache and gated zero committed changes. A separate strict OpenSpec 1.14.3 validation of the rendered FEAT-COM-07 matrix passed with zero issues. All 12 AC IDs are distinct and every matrix row is under 500 characters.

- [ ] Attach the AC-to-test mapping, RED/GREEN commands and results, reviewed SHA, compatible OpenAPI/consumer evidence, UI screenshots and the `pnpm ai:check` summary.
- [ ] Claude records an independent exact-head verdict and resolved findings. This planning document carries no approval. Required CI and applicable product change-control approval precede merge.
- [ ] Record actual READY-to-merge elapsed time, repair rounds, gate time and cleanup disposition in the PR receipt. Use token and cleanup figures only from receipts.

## Residual limitations

A1 covers current branch detail. Legacy rows in any letter case are shown through the expression index. Slice B shipped in #762. AC-COM-07-10 now has live verification at both viewport widths. Further entity rollout belongs to the product owner.

## CI note (2026-12-04)

The Supertest files of manifest line `apps/api/test-manifest/170-branch-activity.txt` now run one at a time (`--test-concurrency=1`). Run in parallel, each booted a full AppModule and together they exceeded the CI Postgres connection limit (`too many clients already`, e.g. run 47175896920). No test or assertion changed.

The root cause was that about fifty API feature modules each listed `PrismaService` in their own providers, so one AppModule boot created one PrismaClient (one connection pool) per module. The new `apps/api/src/prisma/prisma.module.ts` is now the only provider of `PrismaService`; AppModule and every feature module import it instead, so one booted API shares a single client. It is not global, so a feature module compiled alone in a test still resolves `PrismaService`, and `.overrideProvider(PrismaService)` still replaces it everywhere. The worker already had a single `PrismaService` and did not change. The attachments upload Supertest support now reads the shared client from `PrismaModule` because a strict lookup in `AttachmentsModule` no longer finds it there.
