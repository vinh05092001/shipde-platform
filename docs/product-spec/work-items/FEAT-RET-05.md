# FEAT-RET-05 — Return chain of custody: handover and access history

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RET-05` |
| Feature ID | `FEAT-RET-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 79, S06, Returns |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged `return_records` and `shipments` tables, sessions, RBAC (`FEAT-RBAC-01`), the FEAT-RBAC-02 order scope rule (`apps/api/src/orders/order-scope.ts`) and its read/write split (`orderAccess` in `apps/api/src/shipment-drafts/shipment-draft-access.ts`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `GEMINI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A forged or silently edited custody trail hides who held a returned parcel when goods went missing; a leaked trail exposes another shop's staff and returns. |
| Allowed paths | B: `apps/web/src/app/returns/[id]/custody/page.tsx`, `apps/web/src/features/return-custody/return-custody-api.ts`, `apps/web/src/features/return-custody/ReturnCustodyPanel.tsx`, `apps/web/src/features/return-custody/ReturnCustodyScreen.tsx`, `apps/web/src/tests/return-custody.test.ts`, `apps/web/e2e/return-custody.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/return-custody/**`, one import and one module line in `apps/api/src/app.module.ts`, one import and one call in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma` (one new model at the end), `prisma/migrations/20261205060000_feat_ret_05_return_custody/**`, `apps/api/test-manifest/1400-return-custody.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-ret-05-b-custody-ui` |
| Implementation checkout | B: `.worktrees/20261205-ret05b-delivery` from `origin/main` `c28cbac55`. |
| Pull Request | A1: merged on main. B: pending, proposed title `[FEAT-RET-05] Slice B: return chain of custody and handover UI (SCR-RET-01)`. |

## Business outcome

When a returned parcel turns up damaged or short, the shop can show exactly who held it from receipt onwards and who looked at its record, in an order nobody can quietly rewrite. Each handover between warehouse staff and every read of the custody history becomes one sealed event in a per-return chain. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-RET-01](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RET-05: chain of custody, handover and access history. |
| [Use case UC-RET-01](../docs/02-business/USE-CASES.md) | Receive a returned parcel; evidence metadata immutable. |
| [Vertical slice plan](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Slice 6: chain of custody and issue case. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Receive return/evidence; View immutable audit log. Scope includes branch and warehouse. |
| [Current inventory](../evidence/CURRENT-IMPLEMENTATION-INVENTORY.md) | FEAT-RET-05 was DEMO_ONLY: staff and time shown in memory, no tamper seal. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, page pagination, Idempotency-Key, canonical errors. |

## Preconditions and dependencies

`return_records` (one per shipment, merchant-owned) and `shipments` (with `branch_id`, `warehouse_id`) exist on main. No table records custody yet. Receipt scan (FEAT-RET-02), checklist (FEAT-RET-03), evidence (FEAT-RET-04) and issue cases (FEAT-RET-06) are other Work Items running in parallel; A1 depends on none of them and touches none of their files or the `ReturnRecord` model.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the custody API.** `GET /api/v1/returns/{return_id}/custody` (history, newest first) and `POST /api/v1/returns/{return_id}/custody/handovers` (record a handover). Automatic custody events from receipt scan or evidence capture belong to those features once merged; the screen is Slice B.
2. **D2 — Permissions.** Handover needs `shipment:receive_return`. The history is readable with `shipment:receive_return` or `audit:view` (finance reviewers investigating a return). Platform sessions and sessions without a shop are denied. No new permission or role change.
3. **D3 — Handover.** Body `{ to_user_id }`; the holder before is the receiver of the newest handover (null before the first). The receiver must be an active user of the same shop holding `shipment:receive_return` whose own scopes allow writing the return; every refusal is the same `to_user_id NOT_ELIGIBLE` field error so the answer never tells whether a user exists. Handing to the current holder is 409 `CUSTODY_SAME_HOLDER`. Any authorized actor may record a handover (the actor is stored separately from the holders).
4. **D4 — Sealed append-only chain.** Table `return_custody_events`: per return, consecutive `seq` from 1, `event_hash` = SHA-256 of a versioned JSON array (shop, return, seq, type, actor, from, to, server time at millisecond precision, `prev_hash`), `prev_hash` = the previous event's hash. DB checks fix the event shapes and the first-event rule; a trigger rejects every UPDATE. Appends lock the return row (`FOR UPDATE`) in a READ COMMITTED transaction, so one chain grows one event at a time and the head read after the lock is the latest committed one; `(return_record_id, seq)` is unique as a backstop. The history reports `page_chain_intact`: every event on the page matches its seal, numbers are consecutive and each links to the event just older (also across the page boundary). Actor and holder ids are not foreign keys, so the trail survives user removal. Every query on the table carries the session `merchant_id`, the chain-head read included, and a composite foreign key `(merchant_id, return_record_id)` → `return_records(merchant_id, id)` (new unique key on `return_records`) makes an event that pairs one shop with another shop's return impossible (round 4 fix).
5. **D5 — Scope.** The FEAT-RBAC-02 order rule on the return's shipment `branch_id`/`warehouse_id`, via `orderAccess`: out of read scope (or another shop, or absent) is 404 `RESOURCE_NOT_FOUND`; read but not write scope (tenant-wide search, no warehouse) is 403 `SCOPE_FORBIDDEN` for a handover.
6. **D6 — Inputs and HTTP edges.** Authorization runs before the path id, query, body or key is validated. The return id must be a UUID (any case); anything else is the canonical 404, and an undecodable segment (`%FF`) is rewritten to a fixed unknown id before Express decodes it. Query keys are closed (`page` 1–100000, `page_size` 1–200). The handover body is read by a route-scoped reader in `applyBodyParsers`: identity UTF-8 `application/json` only, at most 1024 bytes, no repeated keys, closed keys; a body on the GET is 400. The reader never answers: it records the body problem on the request (`custodyBodyProblem`), drops the request's `Content-Length` and `Transfer-Encoding` headers (body-parser 2.4.0 ignores `_body`, so this is what makes the global JSON parser skip it) and drains the rest unread, so session and permission guards decide first and the service raises the problem (400, or 413 `PAYLOAD_TOO_LARGE`) right after its authorization (round 2 fix; header drop round 3 fix). `Idempotency-Key` is 16–128 code points, not trimmed, never echoed.
7. **D7 — Fresh authorization.** The read re-checks session (status, absolute expiry, 30-day inactivity through `isSessionExpired`), user and permissions with ordinary reads (no role row locks, which would serialize every shop on the system roles). The handover locks the actor, role and role permissions with `lockAndAuthorizeActor` and also applies the full session rule. Lock order is user, role, role permissions, then the return row; the read locks only the return row, so no cycle.
8. **D8 — Errors and caching.** A catch-all filter passes canonical errors only (string code/message, boolean retryable), rebuilds `fields` from strings, maps other 4xx by status and 5xx to 503, anything else to 500 with one structured log line (class name only; a non-UUID correlation id is withheld). Responses are `Cache-Control: private, no-store`, written with `res.end`, so no ETag and never a 304.
9. **D9 — Idempotency.** `(merchant_id, idempotency_key)` is unique. The same key with the same return and receiver replays the stored event (200, `meta.replayed: true`); another request with the key is 409 `IDEMPOTENCY_CONFLICT`. A concurrent first use that loses the unique race is retried once and then resolves as a replay or a conflict.
10. **D10 — Access is recorded by reading.** Every successful history read appends one ACCESS event before the page is read, so the first page already shows the caller's own read. Denied or invalid requests write nothing.
11. **D11 — Stable paging under appending reads (round 2 fix).** Because every read appends, plain page offsets shift between requests and older events could become unreachable. Pages are therefore counted over the events with `seq <= as_of_seq`. The optional query parameter `as_of_seq` (1–2147483647) sets the anchor; without it the anchor is this read's own ACCESS event, so page 1 shows it. A larger anchor is capped at this read's own event. `meta.as_of_seq` (required) returns the anchor used; a client passes it back for pages 2, 3 … so they stay fixed while other reads append. Contract change: new query parameter and meta field on `getReturnCustody`.

## Author boundary and scope

In scope: the two operations above, the table and migration, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: custody events emitted by receipt scan, evidence upload or issue cases (their Work Items); recording reads of evidence files; holder display names; the SCR-RET-01 custody panel (Slice B); exports.

## Business rules and edge cases

- The tenant comes only from the session; another shop's return or user is indistinguishable from a missing one.
- A custody event is never updated; a rewritten row breaks its seal and `page_chain_intact` turns false.
- Validation errors name the field and never echo submitted values.

## API, event and data impact

New operations `getReturnCustody` and `recordReturnHandover`, schemas `ReturnCustodyEvent`, `ReturnCustody`, `ReturnCustodyResponse`, `ReturnCustodyHandoverResponse` and parameter `ReturnId`; generated types exported from `@shipde/contracts`. Migration `20261205060000_feat_ret_05_return_custody` adds `return_custody_events` with an append-only trigger. No outbox event, job or change to an existing operation or model.

## WHERE (key files)

- `apps/api/src/return-custody/custody.controller.ts:42` — routes, guards, shop session, no-store responses.
- `apps/api/src/return-custody/custody.service.ts:43` — history with ACCESS append, handover with idempotency.
- `apps/api/src/return-custody/custody-access.ts:35` — read/write authorization, return-row lock, receiver eligibility.
- `apps/api/src/return-custody/custody-chain.ts:23` — seal, next event, page check (pure).
- `apps/api/src/return-custody/custody-input.ts:30` — path id, query, body and key.
- `apps/api/src/return-custody/custody-http.ts:111` — path rewrite and route-scoped body handling.
- `apps/api/src/return-custody/custody.filter.ts:62` — catch-all canonical envelope.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RET-05-01 | A1. A holder of `audit:view` scoped to the return's warehouse reads the custody, then the next page with the returned `as_of_seq`. | 200 with its own ACCESS event first (seq, server time, hashes), holder null before any handover, `page_chain_intact` true, `meta.as_of_seq` naming the anchor; the next page under that anchor shows the next older event, not a repeat; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RET-05-02 | A1. Warehouse staff hands the return to a colleague, then back. | 201 events with from/to/actor, consecutive seq, `prev_hash` linking to the head; the history shows the new holder. | unit + integration |
| AC-RET-05-03 | A1. The same Idempotency-Key is sent again, then with another receiver; handover to the current holder. | 200 replay of the stored event with no new row; 409 IDEMPOTENCY_CONFLICT; 409 CUSTODY_SAME_HOLDER. | unit + integration |
| AC-RET-05-04 | A1. A caller without a read or handover permission sends a malformed id, query or body (malformed JSON, a body on the GET). | 403 before any input is validated, the body included; with permission, a non-UUID id is 404 and an unknown query key is 400 naming `query`. | unit + integration |
| AC-RET-05-05 | A1. Another shop's owner, an unscoped warehouse user, a return of another shop, a read-only (tenant-wide) caller. | 404 RESOURCE_NOT_FOUND with nothing written; 403 SCOPE_FORBIDDEN for the read-only handover. | unit + integration |
| AC-RET-05-06 | A1. Receivers out of scope, without the grant, unknown, or locked. | 400 `to_user_id NOT_ELIGIBLE`, no event. | unit + integration |
| AC-RET-05-07 | A1. A session past the 30-day inactivity limit. | 401 SESSION_INVALID with `next_action: LOGIN` on both operations. | unit |
| AC-RET-05-08 | A1. A stored event is rewritten; an UPDATE is attempted in the database. | `page_chain_intact` false; the trigger rejects the UPDATE. | unit + integration |
| AC-RET-05-09 | A1. `%FF` id, a body on the GET, malformed, duplicate-key, non-JSON and oversized handover bodies. | 404 / 400 / 400 / 400 / 400 / 413 in the canonical envelope with `meta.correlation_id`, no echo. | unit + integration |
| AC-RET-05-10 | A1. A canonical 409 and a non-HTTP failure reach the filter. | 409 passed through; 500 INTERNAL_ERROR without detail; `private, no-store`. | unit |
| AC-RET-05-11 | B. Strict decoders for custody history pages (`as_of_seq`, `page_chain_intact`, event `seq`/`prev_hash`/holder invariants) and handover responses. | Valid history and handover payloads decode cleanly; broken hash linkage, ACCESS with holders or HANDOVER without recipient return null. | unit |
| AC-RET-05-12 | B. Real Chromium custody screen renders seal status, records handover with `Idempotency-Key`, alerts on `page_chain_intact: false`, handles 409 `CUSTODY_SAME_HOLDER`, 404, 403 and 401. | 0 axe violations; handover sends `Idempotency-Key` and refreshes chain; tamper alert shown when seal broken; raw server messages never leaked. | interaction, Chromium |

## UI states

Slice B ships `/returns/[id]/custody` (SCR-RET-01 custody panel) inside `SessionScreen`: loading, current holder + chain seal badge (`page_chain_intact`), prominent tamper alert when broken, UUID-validated handover form with stable `Idempotency-Key`, anchored `as_of_seq` paginated timeline, 409 same-holder warning, 404 not-found, 403 `ForbiddenPanel`, 401 `signed-out`, and retry recovery.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Custody API (merged) | Table, two operations, contract, AC-01…10. |
| A2 — Producers | Receipt scan and evidence capture append custody events once FEAT-RET-02/04 are merged. |
| B — Screen (this branch) | `/returns/[id]/custody` panel on SCR-RET-01 with strict decoders, unit tests and Chromium specs. AC-11…12. |

- [x] T01 — Record D1–D10 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [x] T03b — Round 2 fixes: body problems raised after authorization (D6), anchored paging (D11); RED → GREEN below.
- [x] T03c — Round 3 fix: drop the body headers of every custody request the reader handled, so the global JSON parser never answers before the guards (D6); RED → GREEN below.
- [x] T03d — Round 4 fix: the chain-head read is scoped by the session shop, every custody query audited for it, and the composite shop/return foreign key added (D4); RED → GREEN below.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on both routes, re-checked inside the transaction; cross-tenant negative test per endpoint.
- [x] Append-only, hash-chained evidence with server time; no client free text or correlation id stored.

## Verify & RED

AC-RET-05-12 mobile keyboard regression. At 390px, Axe flagged the custody history table because Tab skipped its horizontal scroll region. Chromium now focuses the named table region from the recipient field after handover, and ArrowRight scrolls it in the production build. Axe reported zero violations in the 1440px and 390px production views.

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/return-custody/custody.unit.spec.ts src/return-custody/custody-service.unit.spec.ts` (16 tests).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RET-05-01, 02 | `apps/api/src/return-custody/custody-service.unit.spec.ts` | RED with the ACCESS append removed from `history`: no event returned and the handover page showed seq 2,1 instead of 3,2. GREEN: pass. |
| AC-RET-05-04 | `apps/api/src/return-custody/custody-service.unit.spec.ts` | RED with the return id validated before `authorizeRead`: a caller without permission got 404 instead of 403. GREEN: pass. |
| AC-RET-05-08 | both unit specs | RED with the seal and `prev_hash` checks removed from `pageIntact`: a rewritten event and a broken link still reported intact. GREEN: pass. |
| AC-RET-05-09 | `apps/api/src/return-custody/custody.unit.spec.ts` | RED with the duplicate-key check removed: `{"to_user_id":…,"to_user_id":…}` passed to the route. GREEN: pass. |
| AC-RET-05-04 (round 2) | both unit specs | RED on `e4aae234`: malformed JSON, duplicate keys, non-JSON, oversized bodies and a body on the GET were answered 400/413 by the body reader before any guard (the reader wrote the response; `next` never ran). Causal RED with the post-authorization `bodyRejected` removed from `handoverIn`: an authorized caller's malformed body passed on. GREEN: the reader only records the problem; a caller without permission gets 403, an authorized one the canonical 400/413. |
| AC-RET-05-01 (round 2) | `apps/api/src/return-custody/custody-service.unit.spec.ts` | RED on `e4aae234`: after one handover, pages 1, 2, 3 of size 1 returned seq 2, 2, 2 and the handover (seq 1) was never reached. Causal RED with the `seq <= as_of_seq` filter removed: page 2 under the anchor repeated the newest events. GREEN: page 2 under `as_of_seq` from page 1 shows the handover, chain intact. |
| AC-RET-05-04 (round 3) | `apps/api/src/return-custody/custody.unit.spec.ts` | Test through the real `applyBodyParsers` chain (Nest `ExpressAdapter`, body-parser 2.4.0, local socket). RED on `b8a71c58`: a handover with `Content-Type: application/json; charset=iso-8859-1` got 415 from the global JSON parser instead of reaching the guards. Causal RED with the header drop removed: 415 again. GREEN: charset, gzip, malformed, oversized (length and chunked), GET body and a valid body all reach the guards with the recorded problem (or the parsed body). |
| AC-RET-05-05 (round 4) | `apps/api/src/return-custody/custody-service.unit.spec.ts`, `custody.supertest.spec.ts` | Unit: a foreign shop's event (seq 9) on the same return id. RED on `3054d4ad`: the handover chained to it, the history showed seq 11, 10 instead of 2, 1. GREEN with `merchant_id` in the head read: seq 2, 1, first `prev_hash` null, and every recorded custody-event `where` carries the session shop. DB: inserting this shop's event onto the other shop's return is rejected with P2003 (HTTP + PostgreSQL suite, CI gate). |
| AC-RET-05-03, 05, 06, 07, 10 | unit specs | GREEN: pass. |
| AC-RET-05-01…09 | `apps/api/src/return-custody/custody.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1400-return-custody.txt` in the isolated gate. |
| AC-RET-05-11 | `apps/web/src/tests/return-custody.test.ts` | B GREEN (2026-12-05): `bun src/tests/return-custody.test.ts` passed all custody page and handover decoder assertions. |
| AC-RET-05-12 | `apps/web/e2e/return-custody.interactions.spec.ts` | B GREEN (2026-12-05): 6/6 serial Chromium tests passed (sealed chain + handover with `Idempotency-Key` + 0 axe violations, tamper alert, 409 `CUSTODY_SAME_HOLDER`, 404 not-found, 403 forbidden, 401 signed-out). |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RET-05 --file docs/product-spec/work-items/FEAT-RET-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/return-custody/custody.unit.spec.ts src/return-custody/custody-service.unit.spec.ts src/return-custody/custody.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

| Round | Head | Reviewer | Verdict | Findings and fixes |
|---|---|---|---|---|
| 1 | `a5cd1738` | independent cross-family | PASS | none |
| 2 | `e4aae234` | Codex | CHANGES_REQUIRED | P1 body validated before authorization (malformed JSON 400 before the permission guard's 403, AC-RET-05-04): the reader records the problem and the service raises it after authorization (D6), same fix for a body on the GET. P1 paging made events unreachable because each read appends before the offset: anchored paging `as_of_seq` (D11), OpenAPI and contracts updated. |
| 3 | `b8a71c58` | Codex | CHANGES_REQUIRED | P1 the global JSON parser still answered 415/400 before the guards: body-parser 2.4.0 ignores `_body`, and the reader called `next()` with the stream unfinished. Fix: the reader drops `Content-Length` and `Transfer-Encoding` (and clears `req.body`) after recording the problem or reading the body, then drains the stream; `_body` removed. |
| 4 | `3054d4ad` | Codex | CHANGES_REQUIRED | P1 the chain-head read in `append` looked up the newest event by `return_record_id` only (AGENTS.md: every tenant-owned query carries the session `merchant_id`), so a mismatched event could supply the next seq and `prev_hash`. Fix: `merchant_id: actor.merchantId` in the head read; all custody queries audited (history page, holder, idempotency lookup, head, session, receiver, return lock already scoped); composite foreign key `(merchant_id, return_record_id)` in the branch migration so such an event cannot exist. |
| 5 | pending | Codex | pending | |
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Custody starts with the first recorded handover: receipt scan and evidence capture do not emit custody events until A2. Every history read adds an ACCESS event, so the chain grows with reads; pages keep responses bounded, and a client that pages without passing `as_of_seq` back gets shifting pages (the documented way is to pass it back). The page check proves integrity of the page and its link to the older event only; a full-chain verification job is not in A1. The HTTP + PostgreSQL suite was not executed locally.

### Return custody design follow-up
- Use the console header, seal pill, page counts and responsive history cards.
- Preserve custody checks, anchored paging and handovers; expose internal references only on demand.
