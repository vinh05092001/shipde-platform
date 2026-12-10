# FEAT-AUD-08 — An audit run is kept exactly as it ran; rerunning makes a new run

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-08` |
| Feature ID | `FEAT-AUD-08` |
| Status | `IN_PROGRESS` |
| Delivery order | 105, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-AUD-01` Slice A1 (branch `feat/feat-aud-01-a1-expected-fee`, PASSed, not yet merged): the expected-fee calculation is the only audit rule on any branch, and main has no audit-run model (D1). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order read scope rule (`FEAT-SRC-01`) and the `FEAT-TRK-04` session re-read and body/path guards. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A run that changed after the fact, or a rerun that overwrote it, would let a later rate edit silently rewrite evidence Finance already relied on; a leaked run exposes another shop's parcels and contract prices. No carrier call, no money movement. |
| Allowed paths | Slice B: `apps/web/src/features/audit-runs/**`, `apps/web/src/app/reconciliation/audit-runs/**`, `apps/web/src/tests/audit-runs.test.ts`, `apps/web/e2e/audit-runs.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/audit-runs/**`, `apps/api/src/expected-fees/{expected-fee-inputs,expected-fee.service}.ts`, `apps/api/src/tracking/{tracking-actor,tracking-body-guard,tracking-path-guard}.ts`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, `prisma/migrations/20261205130000_feat_aud_08_audit_runs/`, `apps/api/test-manifest/1240-audit-runs.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-aud-08-b-audit-runs-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `8a26cee3c`. A1: `.worktrees/aud08`. |
| Pull Request | A1 merged. Slice B pending, proposed title `[FEAT-AUD-08] Slice B: immutable shipment audit runs UI (SCR-AUD-01)`. |

## Business outcome

Finance runs the expected-fee audit of a shipment and gets a run that keeps the inputs and rate rules it used and the result it produced. When a rate card or a weight changes later, the run still shows what was checked and why; running again creates the next run, linked to the one before, so the history of what was audited is never lost or overwritten. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Backend architecture, Audit run](../docs/06-architecture/BACKEND-ARCHITECTURE.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-08: snapshot inputs/rules; rerun creates a new run. |
| [Backend architecture](../docs/06-architecture/BACKEND-ARCHITECTURE.md) | Audit run step 2 "Build immutable input snapshot"; database rule "Raw/evidence/audit tables are immutable". |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `AuditRun.input_snapshot_hash`, required, immutable reproducibility. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-02 missing data affects only checks needing it; BR-RATE-02 unapproved rules give non-authoritative results (inherited from FEAT-AUD-01). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit and View contract rates. |

## Preconditions and dependencies

The FEAT-AUD-01 A1 calculation (foundation rate cards, base freight only, `authoritative: false`) is the rule set a run applies. Audit periods, promoted statement imports, matching and findings (FEAT-AUD-02…07, the period run `POST /audit-periods/{id}/runs`) are not on main, so A1 audits one shipment per run.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Base and unit.** Main has no audit-run model or audit rule; FEAT-AUD-01 A1 (PASSed, unmerged) has the only rule. A1 stacks on it and runs that rule for one shipment. A run is one row in the new `audit_runs` table; period runs, findings and an official-run choice come in later slices.
2. **D2 — Immutability.** A run is inserted once and never updated: a `BEFORE UPDATE` trigger raises `restrict_violation` on any row change, as for `shipment_draft_versions`. The API has no update or delete. Rows go away only with their shop or shipment (cascade), as other tenant history does.
3. **D3 — Rerun.** Every create with a new Idempotency-Key is a new run: `run_number` is the shipment's next number and `previous_run_id` links the latest earlier run (`run_number = 1` exactly when there is none, a CHECK). A rerun with unchanged inputs and rules is still a new run with the same `input_snapshot_hash`.
4. **D4 — Concurrency.** One RepeatableRead snapshot with the actor locks. Unique `(shipment_id, run_number)` and unique `previous_run_id` make the chain linear: of two concurrent runs only one insert commits; the other gets a unique violation (raised whatever the snapshot) and is retried once in a fresh snapshot, where it becomes the next run or replays its key. A second loss is 409 `AUDIT_RUN_CONFLICT`, retryable. The composite FK `(previous_run_id, merchant_id, shipment_id)` keeps a link inside one shop and shipment.
5. **D5 — Rules version.** `rule_set = EXPECTED_BASE_FREIGHT`, `rule_version = 1` (CHECK lists). A change to the calculation bumps the version, so a stored run always names the rule it ran.
6. **D6 — Snapshot.** `inputs` holds the shipment facts the rule reads (weights, dimensions as three numbers or null, created_at, carrier account), the origin warehouse and province, the destination order and province, and the resolved route; `rules` holds the rate date, the 0–2 cards found and the route's tiers (money as integer VND; a value outside the signed safe-integer range fails closed with a non-retryable 500). The result is calculated from the snapshot itself, not from the live rows, so a stored run always reproduces from what it stores. `input_snapshot_hash` is the SHA-256 of the snapshot JSON as built (fixed key order).
7. **D7 — Idempotency and create order.** `Idempotency-Key` is required: 16–128 printable ASCII characters (so the code-point length equals the stored length; the DB CHECK uses the same pattern). One key names one run of one shop forever. Create checks, in this order: (1) a body is the D9 400, unread; (2) session and both permissions under the actor locks (401 / 403); (3) the requested shipment is resolved by the order read rule (`shipmentInScope`, the rule `readFeeInputs` and `getShipmentExpectedFee` use): a malformed, unknown, foreign or out-of-scope id is the D8 audited 404 whatever the key, absent, invalid or already used; (4) the key is validated (400 `VALIDATION_ERROR`); (5) a used key replays its run with 200 when it names the requested shipment, and is 409 `IDEMPOTENCY_CONFLICT` when it names another shipment; (6) otherwise a new run (201).
8. **D8 — Permission, scope and audit.** `reconciliation:run_review_audit` (route guard) and `reconciliation:view_contract_rates` (re-checked; a run reveals tier prices). Create is a write: `lockAndAuthorizeActor` plus the full session re-read (revocation, expiry, inactivity) in the same transaction. Read is read-only: the FEAT-TRK-04 non-locking reader. Both apply the order read rule to the shipment; foreign, missing, out-of-scope and malformed ids give the same 404 with one `AUDIT_RUN_CREATE_DENIED` / `AUDIT_RUN_READ_DENIED` audit row. On create this is D7 step 3: after the session and permission checks and before any use of the Idempotency-Key, so the 404 holds whatever the key. A created run writes one `AUDIT_RUN_CREATE` row with ids, numbers, hash and status only (no province, tracking code or client free text; the correlation id only when a UUID).
9. **D9 — Transport.** Both routes take no body (canonical 400 unread); undecodable ids are rewritten before routing; responses are `Cache-Control: private, no-store` via `res.end` (no ETag); the `/orders` catch-all filter gives the canonical envelope.

## Author boundary and scope

In scope: `POST /api/v1/shipments/{id}/audit-runs`, `GET /api/v1/audit-runs/{id}`, the `audit_runs` table and migration, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: period runs, statement matching and findings, queued/running/failed states and the official-run choice, run lists, and the SCR-AUD-01 screen.

## Business rules and edge cases

- The tenant comes only from the session; another shop's shipment or run is indistinguishable from a missing one.
- A run stays readable only while its shipment is in the reader's scope.
- An inconclusive result (`NO_RATE`, `DATA_INCOMPLETE`, `RATE_AMBIGUOUS`) is stored like any other: the run records why it could not calculate.

## API, event and data impact

New operations `createShipmentAuditRun` and `getAuditRun`; schemas `AuditRun` and `AuditRunResponse`, exported from `@shipde/contracts`. New table `audit_runs` with the immutability trigger. No event. The FEAT-AUD-01 reads move into `readFeeInputs`/`shipmentInScope` (same queries, same order); `assertLiveSession` is exported; the body-free guard takes a method; the path guard also matches the audit run routes.

## WHERE (key files)

- `apps/api/src/audit-runs/audit-runs.service.ts:89` — create with the retry after a unique violation (D4).
- `apps/api/src/audit-runs/audit-runs.service.ts:136` — locks, key, replay, link and insert.
- `apps/api/src/audit-runs/audit-runs.service.ts:112` — read with scope re-check.
- `apps/api/src/audit-runs/audit-run-snapshot.ts:116` — snapshot, hash and result from the snapshot (D6).
- `apps/api/src/audit-runs/audit-runs.controller.ts:58` — routes, 201/200, no-ETag responses.
- `prisma/migrations/20261205130000_feat_aud_08_audit_runs/migration.sql:51` — immutability trigger; table, CHECKs and chain keys above it.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-08-01 | A1. The owner runs the audit of a shipment. | 201 run 1 with no previous run, the inputs, rules and result; the result reproduces from the snapshot; hash present; one audit row without provinces or free text; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-08-02 | A1. The rate changes, then the audit runs again. | 201 run 2 linked to run 1 with the new amount; run 1 reads back unchanged; a direct UPDATE of a run is refused by the database. | unit + integration |
| AC-AUD-08-03 | A1. On a requested shipment the actor can read: the same key again, a key used for a different shipment, no or a bad key. | Checked in the D7 order: (1) permissions (403 before the key); (2) the requested shipment resolves in scope (otherwise the AC-AUD-08-05 404); (3) no or a bad key is 400 VALIDATION_ERROR; (4) the same key on its shipment is 200 with the same run; a key used for a different shipment is 409 IDEMPOTENCY_CONFLICT. | unit + integration |
| AC-AUD-08-04 | A1. Two runs of one shipment at once. | Consecutive run numbers, each linked to the previous; a second lost insert is 409 AUDIT_RUN_CONFLICT. | unit + integration |
| AC-AUD-08-05 | A1. A warehouse-scoped accountant, another shop's owner, unknown and malformed ids, each with a valid, used, invalid or no Idempotency-Key. | The same audited 404 with one denial row for create and read. On create, in the D7 order: (1) permissions; (2) the requested shipment is resolved, and a malformed, unknown, foreign or out-of-scope id is this 404 before the key is read, so whatever the key. | unit + integration |
| AC-AUD-08-06 | A1. No session, a role without the permissions, a body, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN. | unit + integration |
| AC-AUD-08-07 | B. Operator runs audit #1, prepares a fresh Idempotency-Key for rerun #2, inspects linked immutable run #1 via `previous_run_id`, and sees safe Vietnamese banners on 409/403/401. | Run #1 (`201`) and linked rerun #2 (`201`) render integer VND totals, SHA-256 snapshot hash, inputs/rules/tiers snapshot, non-authoritative BR-RATE-02 notice; clicking previous run fetches immutable run #1; 409/403/401 render safe messages with correlation IDs and zero raw server text; AxeBuilder 0 violations. | `apps/web/src/tests/audit-runs.test.ts` + `apps/web/e2e/audit-runs.interactions.spec.ts` |

## UI states

Slice B adds `/reconciliation/audit-runs` (SCR-AUD-01) with idle, loading, created (`201`), idempotent replay (`200`), inconclusive reason breakdown, non-authoritative BR-RATE-02 notice, run-chain navigation (`previous_run_id`), forbidden (`403`), conflict/not-found/unavailable error, and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Immutable shipment runs (merged) | Run, store and read one shipment's expected-fee audit; rerun chain; AC-01…06. |
| A2 — Period runs | Runs over an audit period with findings (FEAT-AUD-02…07) and the official-run choice. |
| B — Screen (this branch) | Immutable shipment audit runner & snapshot viewer at `/reconciliation/audit-runs` (SCR-AUD-01); AC-AUD-08-07. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement the table, module and contract; unit rows GREEN; causal RED recorded.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; tiers only through the shop's card; the run chain FK stays inside one shop and shipment.
- [x] Session, RBAC and permission guards on both routes; cross-tenant negative tests.
- [x] Denials and creates write one audit row holding only ids, numbers and a UUID correlation id.
- [x] Integer VND; out-of-range money fails closed. Stored runs are immutable in the database. No external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/audit-runs/audit-runs.unit.spec.ts src/audit-runs/audit-run-snapshot.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-08-02 | `apps/api/src/audit-runs/audit-runs.unit.spec.ts` | RED with `previous_run_id` always null: the rerun was not linked. GREEN: pass. |
| AC-AUD-08-03 | same | RED with the key validated before `lockAndAuthorizeActor`: a role without view_contract_rates got 400 instead of 403. GREEN: 403. |
| AC-AUD-08-04 | same | RED with no retry after a unique violation: one lost insert gave 409. GREEN: the retry became run 1. |
| AC-AUD-08-01 | same | RED with the raw `dimensions` JSON stored: an extra key reached the snapshot. GREEN: three sides only. |
| AC-AUD-08-05 | same | RED (round 1 finding) with the replay check before the id check: a used key on `not-a-uuid`, an unknown UUID or an out-of-scope shipment gave 409 `IDEMPOTENCY_CONFLICT` and no denial row. GREEN: 404 `RESOURCE_NOT_FOUND` with one `AUDIT_RUN_CREATE_DENIED` row each. |
| AC-AUD-08-05 | same | RED (round 4 finding) with the key validated before the shipment was resolved: a well-formed unknown UUID (and an out-of-scope shipment) with `Idempotency-Key: short` gave 400 `VALIDATION_ERROR` and no denial row. GREEN: 404 `RESOURCE_NOT_FOUND` with one `AUDIT_RUN_CREATE_DENIED` row; an in-scope shipment with that key is still 400. |
| AC-AUD-08-01…06 | both unit specs, plus the FEAT-AUD-01 and `tracking.unit.spec.ts` specs (shared reader and guards) | GREEN: 9 of 9 (audit-run specs, round 4) and 25 of 25 pass. |
| AC-AUD-08-01…06 | `apps/api/src/audit-runs/audit-runs.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1240-audit-runs.txt` for the isolated gate. |

### Accessibility follow-up for AC-AUD-08-07

The captured rate tiers table is a named, keyboard-focusable region with a visible focus indicator. Run and lookup controls preserve rerun and idempotency behavior.

The official UI audit, focused Chromium interactions and a production Next build verified this follow-up. Eleven fixture-backed browser states reported zero Axe violations, no horizontal page overflow and no browser errors. Run details at 1440 px and 390 px were visually inspected.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-08 --file docs/product-spec/work-items/FEAT-AUD-08.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit-runs/audit-runs.unit.spec.ts src/audit-runs/audit-run-snapshot.unit.spec.ts src/audit-runs/audit-runs.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 (Codex, head `6f3ce41e`): CHANGES_REQUIRED. P1: a used Idempotency-Key on a malformed shipment id returned 409 `IDEMPOTENCY_CONFLICT` before the D8 denial. Fix: create() refuses a malformed id (audited 404) right after authorization and before the key; a key reused on another shipment is 409 only when that shipment is in scope, otherwise the audited 404 (same class: unknown and out-of-scope UUIDs).
- Review round 2 (Codex, head `4515c552`): CHANGES_REQUIRED. P1: the createShipmentAuditRun contract still said a key used for another shipment is 409 `IDEMPOTENCY_CONFLICT`, contradicting the round 1 fix (D7/D8). Fix: the operation, 404 and 409 descriptions (OpenAPI and generated `packages/contracts/src/openapi.ts`) limit 409 to a different shipment the actor can read and name the audited 404 for foreign, missing, out-of-scope and malformed ids with a used key; AC-AUD-08-03 wording aligned. Docs/contract only.
- Review round 3 (Codex, head `caba2c2a`): CHANGES_REQUIRED. P1: the 409 response description said the key must name a run of a shipment the actor can read, but the service (D8) checks the shipment in the request URL, so a key from readable shipment A reused on out-of-scope shipment B is the audited 404, not 409. Fix: the operation, 404 and 409 descriptions (OpenAPI and generated `packages/contracts/src/openapi.ts`), D7 and AC-AUD-08-03 make the requested shipment the subject of the visibility check. Docs/contract only.
- Review round 4 (Codex, head `f2953e1a`): CHANGES_REQUIRED. P1: the contract said a foreign, missing or out-of-scope shipment is the audited 404 whatever the key, but create() validated the Idempotency-Key (400, no denial row) before resolving a well-formed shipment id. Fix (code follows the contract): create() resolves the requested shipment with `shipmentInScope` right after the session and permission checks and before the key, so every unresolvable id is the audited 404 whatever the key; the key is validated next, then replay or 409. The replay path no longer re-checks scope (the requested shipment is the key's shipment and already resolved). D7, D8, AC-AUD-08-03/05 and the OpenAPI descriptions state the numbered order.
- Review round 5: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

A1 audits one shipment per run with the FEAT-AUD-01 base-freight rule only; results stay non-authoritative until approved rate versions exist. Runs have no QUEUED/RUNNING/FAILED/OFFICIAL states yet (they are synchronous and complete when stored). Deleting a shop or shipment still removes its runs (cascade). The HTTP + PostgreSQL suite was not executed locally.

### Follow-up receipt (2026-12-08)

- `2026-12-08` (`fix/feat-aud-08-bind-session-token`): Bound `createShipmentAuditRun` and `fetchAuditRun` to the active `SessionScreen` token instead of re-reading `localStorage` on each call, with Chromium Playwright cross-tab token regression coverage.

## Form error verification

A rejected run or lookup submit now marks the field the message is about with `aria-invalid="true"` and `aria-describedby` pointing at the `role="alert"` message, and moves focus to it (the shipment UUID first, then the Idempotency-Key). Editing the field clears the mark. The base build showed the message but left focus on the button and the field unmarked. Chromium passed all 6 audit run interaction tests including the new one, which also asserts no request is sent; typecheck, targeted lint, format and the audit run unit tests passed.

- The audit workspace uses shared icon headers, white sections, a lookup bar, semantic totals and compact status pills.
- Keep the run controls, idempotency, immutable links and scope checks unchanged; place snapshot and record references behind technical disclosures.
- Extend the interaction assertions for the non-authoritative warning, disclosed rate-card reference and stacked tiers at 390 px.
- 2026-12-10 (AC-AUD-08-07): Removed a duplicate closing row tag from the captured-tier table. The 390 px interaction test now loads the app stylesheet to verify the stacked rows, viewport width and accessibility.
- Verification: web typecheck, all 261 web unit-test files, repository lint and the style/VND guard passed. All 6 audit-run Chromium interactions passed, with zero axe violations on desktop and at 390 px.
