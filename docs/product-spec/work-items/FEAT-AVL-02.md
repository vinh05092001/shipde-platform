# FEAT-AVL-02 — Explain why a shipment has no carrier option and offer a way forward

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AVL-02` |
| Feature ID | `FEAT-AVL-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 45, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 reads shipment drafts from merged `FEAT-SHP-01` code, carrier accounts from merged `FEAT-CAR-02`, the account decision of merged `FEAT-CAR-09`, order scopes of `FEAT-RBAC-02` and sessions of `FEAT-AUTH-06`. A1 does not depend on `FEAT-AVL-01`; A2 consumes the live serviceability check of merged `FEAT-AVL-01` A1 (#747). |
| Assigned author | `CLAUDE` (A1 and Slice B 2026-12-03, A2 2026-12-04, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. An outage shown as "unsupported" breaks BR-AVL-02. A cross-tenant or out-of-scope probe could reveal another shop's draft or accounts. Recipient address values must not leak into the plan. |
| Allowed paths | A1 API, tests and contracts, the Slice B web paths and the A2 paths, listed under Author boundary and scope; this Work Item, its delivery register row and its traceability row. |
| Reviewer | Codex, fresh independent review of the exact implementation head |
| Branch | `feat/feat-avl-02-a2` |
| Implementation checkout | A1 `.worktrees/avl02` on main `89fca20e`; Slice B `.worktrees/avl02b` on main `8d8962ce`; A2 `.worktrees/avl02a2` on main `bbb08908`. |
| Pull Request | A1 #781 merged (`6260c05d`). B #839 merged (`d44baaad`). A2 pending, proposed title `[FEAT-AVL-02] Slice A2: show the carrier's own reason when it refuses a draft's route or needs more input`. |

## Business outcome

When no carrier can serve a shipment, the operator must not hit a dead end. Ship Dễ explains the known reasons (a missing input, a carrier outage, an account to repair, a carrier only usable on its portal, no carrier connected) and offers the way forward: edit the input, retry, fix the connection, keep the draft or ship through a manual carrier. Entered data is never lost. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [E2E journey](../docs/08-testing/ACCEPTANCE-AND-E2E.md)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Baseline DEC-003](../docs/00-control/BASELINE-AND-DECISIONS.md) | Carrier API failure is UNKNOWN, not UNSUPPORTED. |
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AVL-02: "Explain reasons, edit input, retry, save draft or manual carrier". |
| [Business rules BR-AVL-02 and the serviceability decision table](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Timeout/5xx → UNKNOWN_ERROR, retry/manual. Authentication or permission error → ACCOUNT_ACTION_REQUIRED, fix connection. Invalid input → INPUT_REQUIRED, correct fields. Explicit rejection → UNSUPPORTED, show reason/edit. |
| [Screen SCR-QUOTE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | "Save draft or manual carrier when no option." "UNKNOWN_ERROR offers retry and carrier incident detail, not unsupported text." |
| [Agent contract](../docs/10-ai-collaboration/AGENT-CONTRACT-DETAILS.md) | "When no carrier can serve an address, explain known reasons and offer edit, retry, draft or documented manual fallback; API failure must not be shown as route unsupported." |
| [Acceptance E2E](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Invalid/unsupported route → show reasons → edit ward/parcel → retry without re-entry → obtain option or save manual draft. |
| [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) and [FEAT-CAR-09](FEAT-CAR-09.md) | Serviceability and create evidence per carrier; the per-account API-or-manual decision reused here. |
| [Register](../docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv) and [traceability](../docs/00-control/TRACEABILITY.md#initial-traceability) | Order 45, S03. A1 adds its traceability row. |

## Preconditions and dependencies

A shipment draft (FEAT-SHP-01) is already the saved form of the operator's input: keeping it is the "save draft" path, and editing it is the "edit input" path (PATCH with version check). Carrier accounts carry `carrier_code`, `status`, `environment`, `permission_profile` and an optional `warehouse_id`. A1 explains every reason that is knowable without a carrier call. FEAT-AVL-01 A1 (merged, #747) adds the deterministic eligibility precheck and the carrier probe seam (`SERVICEABILITY_PROBE`, bound to `UnconnectedProbe` until an adapter slice binds a real one); A2 adds the per-account UNSUPPORTED and INPUT_REQUIRED answers that only that check gives.

## Decisions and clarification markers

Each decision was taken by the author (Claude) under the Operator's standing authorization; the Operator may override. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — Route and audience.** `GET /api/v1/shipment-drafts/{id}/recovery`, in its own `shipping-recovery` module so the FEAT-SHP-01 folder stays untouched. It needs `shipment:create_update`, exactly like reading the draft, and reuses the draft routes' error filter, no-store writer and body drain. Platform admins and sessions without a shop are refused (403) before the id is read.
2. **D2 — One non-locking snapshot.** The route is read-only, so session (ACTIVE, absolute expiry and inactivity, via the shared `readActorPermissions`), user, role, permissions, grants, draft, order and accounts are ordinary reads in one RepeatableRead transaction (`inScopeSnapshot`). No FOR UPDATE: a read never queues behind role administration. A session that ended after the guard is 401 SESSION_INVALID with `next_action: LOGIN`.
3. **D3 — Input reasons.** Every serviceability check needs a sender warehouse that resolves to a shop row, and a recipient province, district and ward. Missing ones are listed as `{ field, code: REQUIRED }`. Only presence is read; recipient values never leave the service. Weight and payer are already required by every draft (FEAT-SHP-01) and are not repeated.
4. **D4 — Account reasons.** Each account goes through the FEAT-CAR-09 plan for SERVICEABILITY and CREATE_SHIPMENT. Account unavailable for a temporary outage (DEGRADED) → `UNKNOWN_ERROR` with RETRY and MANUAL_CARRIER, never unsupported. Not verified or inactive → `ACCOUNT_ACTION_REQUIRED` with FIX_CONNECTION and MANUAL_CARRIER. Serviceability or create evidence not verified official, or an observe-only profile → `MANUAL_ONLY` with its reason and MANUAL_CARRIER. Otherwise `CHECKABLE`. Unknown values fail closed through CAR-09.
5. **D5 — Recovery actions.** `no_option` is true when an input is missing or no account is CHECKABLE. Actions, in one fixed order and each once: EDIT_INPUT (missing input and write scope), CONNECT_CARRIER (no usable account), RETRY (an outage), FIX_CONNECTION (an account to repair), CHECK_OPTIONS (only when there is an option), KEEP_DRAFT and MANUAL_CARRIER (always when there is no option). `editable` says whether the caller has write scope.
6. **D6 — Accounts considered.** The accounts the user may use (the CAR-02 `accountScope` filter, imported unchanged) that are bound to no warehouse or to the draft's sender warehouse, oldest first, at most 100 (a shop has a handful). Account ids and carrier codes are returned; labels, credentials and references are not.
7. **D7 — Malformed ids.** Foreign, missing, out-of-scope, non-UUID and undecodable ids all return the same 404 RESOURCE_NOT_FOUND. As in FEAT-TRK-04 D6, a path guard registered in `applyBodyParsers` replaces an undecodable id segment before Express decodes it, so `%FF` never becomes Express's bare 400; the guards still answer 401/403 first.
8. **D8 — No write, no audit.** The read changes nothing and writes no audit row; a repeated read returns the same plan.
9. **D9 — Slice B panel (2026-12-03, Claude).**
   1. *Placement.* SCR-QUOTE-01 is not on main (FEAT-QTE-01 #754 is open), so the panel is the standalone `ShipmentRecoveryPanel` (`apps/web/src/features/shipment-recovery/`) on its own route `/shipments/drafts/{id}/recovery`. SCR-QUOTE-01 mounts the same component when its list is empty; no screen of another feature is edited.
   2. *Actions.* Each action of the plan, in the API order. RETRY (and "Kiểm tra lại" when RETRY is absent) re-reads the plan; CONNECT_CARRIER and FIX_CONNECTION open the carrier accounts screen; KEEP_DRAFT returns to the shipments view, the draft being already saved. EDIT_INPUT and CHECK_OPTIONS need the draft editor or SCR-QUOTE-01: a host passes `host` callbacks (also for KEEP_DRAFT and MANUAL_CARRIER); without a host they are an instruction, never a fake button. MANUAL_CARRIER (round-1 fix): the FEAT-CAR-09 manual checklist screen is not on main (CAR-09 B is open; `/settings/carriers/capabilities` is CAR-06 evidence and cannot do it), and its A1 read `GET /carrier-accounts/{id}/fallback` gives only channels, needs another permission (`iam:carrier_catalog:read`) and has no steps, so without a host MANUAL_CARRIER is an instruction naming the plan's portal carriers (log in to the carrier portal, create the waybill from this draft; the draft is kept), never a link. CAR-09 B or SCR-QUOTE-01 takes it over through `host.MANUAL_CARRIER`.
   3. *Wording.* The reasons use the five Vietnamese groups of the UI states; an outage reads "Hãng đang gián đoạn" with a temporary-incident reason and never unsupported wording.
   4. *Decoding.* Closed ShipmentRecoveryEnvelope: exact keys, the draft asked for, known enums, actions unique in the fixed order, a real calendar `evidence_date`, at most 100 accounts and a safe `meta.correlation_id`. Anything else is a failure with its lookup code.
   5. *Session.* No permission pre-gate: the API decides and a 403 locks the panel from the status line, bound to the token that got it. A 401 signs out only when it answered the token still stored, so a stale tab never wipes a newer sign-in. No module memory is kept.
   6. *Pending.* While a re-read is pending the last plan stays shown, the re-check buttons are disabled and Enter does nothing; an older answer is dropped.
   7. *Lookup codes (round-1 fix).* Every state shows one: loading shows this read's client request id (`web-…`, the same code a lost answer then reports; the API's CORS accepts no request correlation header, so it is not sent); a 403 shows the `x-correlation-id` header of its status line as soon as it locks, replaced by the body's `meta.correlation_id` once read; not found and failure show the body's code, else the header's, else the request id; a plan shows its `meta.correlation_id`. A 401 leaves the panel for the signed-out notice.

10. **D10 — Slice A2 live serviceability reasons (2026-12-04, Claude).**
   1. *Who.* The live check runs only when the actor also holds `shipment:quote_carrier` (FEAT-AVL-01's permission), read from the same snapshot as the plan; without it the plan is exactly A1's.
   2. *When and which.* Only when the draft has no input issue, and only for accounts whose A1 outcome is CHECKABLE, at most 20 (FEAT-AVL-01 `MAX_ACCOUNTS`), oldest first; the rest stay CHECKABLE. The active services of each carrier in the current catalog revision are read in the same snapshot. Carriers are asked after the snapshot commits, in parallel, each within FEAT-AVL-01's per-probe deadline, through FEAT-AVL-01's `precheck`, `probeWithDeadline` and `fromProbe` and the `SERVICEABILITY_PROBE` and `ELIGIBILITY_RULES` that `ServiceabilityModule` binds (now exported), so an adapter slice binds the probe once for both reads.
   3. *Input.* Built from the draft's current version (weight, dimensions, COD) and the confirmed canonical codes of the sender warehouse and the order recipient, then validated by FEAT-AVL-01's own `parseServiceabilityInput`. Goods are `GENERAL`, because no order or draft stores a goods declaration; the seed rules refuse nothing for `GENERAL`, so no reason is invented. When the input does not validate (for example a recipient address never confirmed to a province code), no carrier is asked and the plan stays A1's. Only reason codes leave the server, never a value.
   4. *Merge.* A CHECKABLE account takes a live answer only when every one of its services is UNSUPPORTED or INPUT_REQUIRED. INPUT_REQUIRED wins when any service needs input (an edit may fix it); the reason is the first reason code of the first such service by service code. A service that is AVAILABLE or undecided (UNKNOWN_ERROR for a timeout, a carrier error, no adapter or partner confirmation, and ACCOUNT_ACTION_REQUIRED) keeps the account CHECKABLE: a timeout is never converted to unsupported and never removes an option (BR-AVL-02). An account with no catalog service stays CHECKABLE.
   5. *Actions.* An UNSUPPORTED or INPUT_REQUIRED account offers EDIT_INPUT (with write scope) and MANUAL_CARRIER, in the order EDIT_INPUT, RETRY, FIX_CONNECTION, MANUAL_CARRIER. The plan offers EDIT_INPUT when an input is missing or such an account exists, and the caller has write scope. no_option keeps its A1 rule (an input missing or no CHECKABLE account).
   6. *Contract.* Additive enum values on `ShipmentRecoveryAccount`: outcomes UNSUPPORTED and INPUT_REQUIRED; reasons ADDRESS_LEVEL_REQUIRED, ROUTE_NOT_SERVED, WEIGHT_LIMIT_EXCEEDED, SIZE_LIMIT_EXCEEDED, COD_LIMIT_EXCEEDED, GOODS_PROHIBITED, GOODS_NOT_ALLOWED_FOR_SERVICE and CARRIER_REJECTED; account action EDIT_INPUT. The Slice B decoder is closed, so it learns the same values with Vietnamese wording: INPUT_REQUIRED reads "Thiếu thông tin", UNSUPPORTED "Hãng không nhận tuyến hoặc kiện này".
   7. *Still a read.* Nothing is written or audited (D8). Because carriers are asked live, a repeated read may differ when a carrier answers differently; with the unconnected probe on main it returns the same plan.
   8. *Deferred.* A live AUTH_ERROR or expired credential as ACCOUNT_ACTION_REQUIRED, and a live timeout or carrier error as UNKNOWN_ERROR with RETRY, wait for a real adapter: on main every probe answers NOT_CONNECTED, and treating that as an outage would remove every option. A goods declaration on the draft belongs to the shipment features.

## Author boundary and scope

A1 paths: `apps/api/src/shipping-recovery/**`, one import and one module entry in `apps/api/src/app.module.ts`, one guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/900-shipping-recovery.txt`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, type aliases in `packages/contracts/src/index.ts`, this Work Item, register row 45 and its traceability row.

In scope for A1: the scoped read, input and account reasons, the action list, canonical errors and contracts. Out of scope: calling carriers (FEAT-AVL-01), quotes, saving a manual-carrier shipment, the retry command itself and the UI.

Slice B paths: `apps/web/src/features/shipment-recovery/**`, `apps/web/src/app/shipments/drafts/[id]/recovery/page.tsx`, `apps/web/src/tests/shipment-recovery.test.ts` with its `apps/web/package.json` test entry, `apps/web/e2e/shipment-recovery*.ts` with its `apps/web/playwright.interactions.config.ts` match, and the docs above. No API, contract or schema change.

A2 paths: `apps/api/src/shipping-recovery/**`, `exports` in `apps/api/src/serviceability/serviceability.module.ts`, `apps/api/test-manifest/905-shipping-recovery-live.txt`, the `ShipmentRecoveryAccount` schema and the `getShipmentDraftRecovery` description in `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, the decoder and labels in `apps/web/src/features/shipment-recovery/` with `apps/web/src/tests/shipment-recovery.test.ts`, and the docs above. No migration.

In scope for A2: the live check and its merge (D10). Out of scope: a real carrier adapter, live outage and authentication reasons (D10.8) and quotes.

## Business rules and edge cases

- Session tenant only; a client-supplied merchant is never read. Empty carrier-account scope lists return no accounts, never all.
- An outage is never reported as unsupported (BR-AVL-02); an outage on a portal-only carrier stays MANUAL_ONLY, as in CAR-09.
- A draft whose sender warehouse is missing is readable but not editable; it is told what is missing and is not offered EDIT_INPUT.
- No recipient name, phone, address or administrative value appears in the response.

## API, event and data impact

New read `GET /api/v1/shipment-drafts/{id}/recovery` returning `ShipmentRecoveryEnvelope`: `data.draft_id`, `draft_version`, `evidence_date`, `no_option`, `actions`, `editable`, `input_issues` and `accounts` (`account_id`, `carrier_code`, `outcome`, `reason`, `actions`), plus `meta.correlation_id`. No migration, event or outbox change. Existing operations are unchanged.

## WHERE (key files)

- `apps/api/src/shipping-recovery/recovery-plan.ts:34` — input reasons; `recovery-plan.ts:48` the per-account decision; `recovery-plan.ts:79` the action list.
- `apps/api/src/shipping-recovery/shipping-recovery.service.ts:63` — the snapshot read; `shipping-recovery.service.ts:98` the scoped account read.
- `apps/api/src/shipping-recovery/shipping-recovery.controller.ts:31` — guarded route.
- `apps/api/src/shipping-recovery/recovery-path-guard.ts:25` — undecodable id rewrite.
- `docs/product-spec/contracts/openapi.yaml:3352` — `getShipmentDraftRecovery`; `openapi.yaml:6614` the `ShipmentRecovery*` schemas.
- `apps/api/src/shipping-recovery/live-read.ts:22` — A2 snapshot reads (draft version, warehouse codes, catalog services); `live-reasons.ts:58` the live input, `live-reasons.ts:80` the merge, `live-reasons.ts:107` the carrier calls; `shipping-recovery.service.ts:145` where the read decides to ask.
- `apps/web/src/features/shipment-recovery/api.ts` — closed decoding and the status-line hook; `ShipmentRecoveryPanel.tsx` the states, 403 lock and 401 rule; `RecoveryPlanView.tsx` the reasons and actions.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AVL-02-01 | A1. A draft lacks the sender warehouse, district or ward. | Each missing input is listed by field with REQUIRED; no value appears. | unit |
| AC-AVL-02-02 | A1. Accounts that are ACTIVE, DEGRADED, TESTING, legacy, REVOKED, observe-only, Viettel Post and a degraded J&T are planned. | CHECKABLE; UNKNOWN_ERROR with RETRY (never unsupported); ACCOUNT_ACTION_REQUIRED with FIX_CONNECTION; MANUAL_ONLY with its reason. Every non-checkable account offers MANUAL_CARRIER. | unit, decision table |
| AC-AVL-02-03 | A1. No account is checkable, none is connected, or an input is missing, with and without write scope. | no_option is true and KEEP_DRAFT and MANUAL_CARRIER are offered, with RETRY, FIX_CONNECTION, CONNECT_CARRIER or EDIT_INPUT as the reasons allow; with an option only CHECK_OPTIONS (and RETRY) is offered. | unit |
| AC-AVL-02-04 | A1. An owner reads the plan of an incomplete draft with a chosen correlation ID, repeats it, then reads a complete draft. | 200, no-store, no ETag, correlation echoed, reasons and actions as above, the account of another warehouse left out, no recipient value, the draft unchanged; the complete draft has an option. | integration, HTTP + PostgreSQL |
| AC-AVL-02-05 | A1. Another shop's owner, an operator scoped to another warehouse, a random, a non-UUID and an undecodable id probe the plan. | The same 404 RESOURCE_NOT_FOUND with meta.correlation_id and without the probed value. | unit (path guard), integration |
| AC-AVL-02-06 | A1. No session (also with an undecodable id), a role without the permission, an operator granted one account, an operator granted none. | 401; 403; only the granted account is listed; no account and CONNECT_CARRIER. | integration, HTTP + PostgreSQL |
| AC-AVL-02-07 | A2. FEAT-AVL-01 returns UNSUPPORTED or INPUT_REQUIRED for an account. | The plan shows the carrier's reason with EDIT_INPUT, still never converting a timeout. | unit (live check with a stub probe and rules, merge table, input build), decoder unit |
| AC-AVL-02-08 | B. The operator opens shipping options with no option. | The screen explains each reason in Vietnamese and every action works by keyboard; editing keeps entered data. | unit (decoder), interactions (stubbed transport) |

## UI states

B. On SCR-QUOTE-01, when `no_option` is true, list the reasons ("Thiếu thông tin", "Hãng đang gián đoạn", "Cần kết nối lại tài khoản", "Chỉ tạo được trên cổng hãng", "Chưa kết nối hãng") and the actions. Never show unsupported text for UNKNOWN_ERROR. Loading, forbidden, not found and failure states show the correlation ID.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Recovery plan read | Draft and account facts → reasons and actions → guarded HTTP read → OpenAPI. AC-01 through AC-06. |
| A2 — Live serviceability reasons | Merge FEAT-AVL-01 outcomes into the plan (D10). AC-07. |
| B — No-option screen | SCR-QUOTE-01 recovery panel. AC-08. |

- [x] T01 — Record D1–D8 and the acceptance matrix.
- [x] T02 — Write the A1 tests and observe RED on the decision table, action list, input reasons and path guard.
- [x] T03 — Implement the route, decision and contract; tests GREEN.
- [ ] T04 — A2 live reasons (D10), unit tests and contract; in progress on `feat/feat-avl-02-a2`.
- [x] T05 — B panel with decoder unit tests and stubbed-transport interactions (D9).

## Constitution check

- [x] Tenant and scope are enforced server-side in the same snapshot as the draft and accounts; foreign and out-of-scope look missing.
- [x] No credential, reference or recipient value leaves the server; errors carry no internal detail.
- [x] No money, no carrier call, no state change.
- [x] RED then GREEN captured for the unit rows; integration rows run in the isolated gate.

## Verify & RED

A1 writer receipt, 2026-12-03, from `apps/api`: `npx tsx --tsconfig tsconfig.json --test src/shipping-recovery/shipping-recovery.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AVL-02-01 | `shipping-recovery.unit.spec.ts` | RED with the district not checked: 1 failed. GREEN: pass. |
| AC-AVL-02-02 | `shipping-recovery.unit.spec.ts` | RED with an outage mapped to MANUAL_ONLY: 2 failed. GREEN: pass. |
| AC-AVL-02-03 | `shipping-recovery.unit.spec.ts` | RED with KEEP_DRAFT never offered: 1 failed. GREEN: pass. |
| AC-AVL-02-05 | `shipping-recovery.unit.spec.ts` | RED with the path guard disabled: 1 failed. GREEN: pass. |
| AC-AVL-02-04–06 | `shipping-recovery.supertest.spec.ts` | Written, type-checked, not run locally (no private database by rule). The controller runs it in the isolated gate. |
| AC-AVL-02-07 | `apps/api/src/shipping-recovery/live-reasons.unit.spec.ts` (A2, `bun test` from `apps/api`) | RED with the merge taking a refusal when only some services refused: 5 passed, 1 failed (timeout and refusal mixed). GREEN: 6 passed. |
| AC-AVL-02-07 | `apps/web/src/tests/shipment-recovery.test.ts` (A2) | GREEN: 4 passed; the decoder accepts UNSUPPORTED and INPUT_REQUIRED with their reasons and still rejects unknown outcomes and EDIT_INPUT after MANUAL_CARRIER. |
| AC-AVL-02-08 | `apps/web/src/tests/shipment-recovery.test.ts` | RED with duplicate actions accepted: pass 2, fail 1. GREEN: pass 3. |
| AC-AVL-02-08 | `apps/web/e2e/shipment-recovery.interactions.spec.ts` | RED with unsupported wording on an outage and with a 401 signing out a newer token: 6 passed, 2 failed. GREEN: 8 passed, 0 failed, 0 skipped; axe clean. |
| AC-AVL-02-08 | `apps/web/e2e/shipment-recovery.interactions.spec.ts` (round 1) | RED on `ed48ef88` with MANUAL_CARRIER linking to the capabilities screen, a code-less loading state and a 403 whose body stalls: 6 passed, 4 failed. GREEN: 10 passed, 0 failed, 0 skipped. |
| AC-AVL-02-08 | `apps/web/e2e/shipment-recovery.interactions.spec.ts`, current-session 401 | RED on `1bc34ce52`: 1 of 3 focused Chromium runs timed out waiting for the heading after the 401 had already signed the session out. GREEN: 8 of 8 after holding the response until the recovery panel is visible. Draft-retention, token removal, and sign-in navigation assertions still run. |

## Verification commands

```sh
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipping-recovery/shipping-recovery.unit.spec.ts src/shipping-recovery/shipping-recovery.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AVL-02 --file docs/product-spec/work-items/FEAT-AVL-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping, the isolated supertest result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

Review rounds:

- Round 1 (Codex, `ed48ef88`): CHANGES_REQUIRED. P1 MANUAL_CARRIER opened the CAR-06 capability evidence screen, not a CAR-09 manual checklist: now an instruction naming the portal carriers, no link (D9.2). P1 the loading state and a 403 with a stalled body showed no lookup code: loading shows the client request id and the 403 lock shows the header's `x-correlation-id` at once (D9.7).
- Round 2: pending.

## Residual limitations

Slice B is proven against a stubbed transport on its own route; EDIT_INPUT and CHECK_OPTIONS become buttons once the draft editor and SCR-QUOTE-01 mount the panel with `host` callbacks. A2 shows the carrier's UNSUPPORTED and INPUT_REQUIRED answers, but on main the probe is unconnected, so only the local eligibility rules can produce them until an adapter slice binds a real probe; live outage and authentication reasons are deferred (D10.8). Account health comes from the account status only; CAR-07 health and CAR-08 breaker state are not consulted yet. The manual-carrier path is an instruction until CAR-09 B or SCR-QUOTE-01 mounts the panel with `host.MANUAL_CARRIER`; recording a shipment created on a carrier portal belongs to the shipment features.
