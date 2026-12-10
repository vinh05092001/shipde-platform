# FEAT-BNK-02 — Suggested match of bank receipts to carrier settlement batches

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BNK-02` |
| Feature ID | `FEAT-BNK-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 112, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on the PASSed, unmerged `FEAT-IMP-05` A1 (`feat/feat-imp-05-a1` at `53ced3d8`, bank statement lines, merged with main `7f5cedcd`), which carries the merged `FEAT-IMP-04` A1 carrier statement batches. Independent of the unmerged `FEAT-BNK-01` exact-reference links. Uses merged sessions and RBAC (`FEAT-RBAC-01`) and the carrier account scope filter (`FEAT-CAR-02`). |
| Assigned author | `MIMI` (Slice B UI), `CODEX` (B follow-up, 2026-12-06), `CLAUDE` (Slices A1–A2) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A loose match taken as a settled receipt would prove that a carrier paid money it did not pay (BR-BNK-04), and a suggestion naming another shop's or an out-of-scope account's batch leaks settlement data. |
| Allowed paths | `apps/api/src/bank-match-suggestions/**`, one import and one module line in `apps/api/src/app.module.ts`, the route guard and (A2) decision reader registrations in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1410-bank-match-suggestions.txt`, (A2) `apps/api/test-manifest/1411-bank-match-decisions.txt`, (A2) one migration `prisma/migrations/20261206220000_feat_bnk_02_suggestion_decisions` and its `prisma/schema.prisma` model, (A2, D14) the stored `match_kind` in the two FEAT-BNK-01 link views (`apps/api/src/bank-matches/match-list.service.ts`, `unlink.service.ts`), `apps/web/src/features/bank-match-suggestions/**`, `apps/web/src/app/reconciliation/bank-statements/[id]/match-suggestions/page.tsx`, `apps/web/src/tests/bank-match-suggestions.test.ts`, `apps/web/e2e/bank-match-suggestions.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, review of the exact implementation head |
| Branch | `fix/feat-bnk-02-decision-identity` |
| Implementation checkout | `.worktrees/20261206-bnk02-decision-fix` from `origin/main`. |
| Pull Request | A1 #872 and Slice B #1123 merged. B follow-up pending. |

## Business outcome

A shop's accountant opens a staged bank statement and sees, for each inbound transaction that carries no usable batch reference, the carrier settlement batches it probably pays: same amount as the batch's net transfer, posted within two weeks after the batch, and whether the payer's masked name looks like the carrier. Every suggestion is marked as needing confirmation; nothing is linked or counted as received until a person confirms it (BR-BNK-01). [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-BATCH-01 Batch and bank](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-BNK-02: amount/date/counterparty requires human confirmation. FEAT-BNK-01 (exact reference) and FEAT-BNK-03 (allocation amounts) are separate. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-BNK-01: amount/date/counterparty alone is suggestion-only. BR-BNK-04: received amounts need bank evidence. |
| [Bank integrations](../docs/05-api-integrations/OMS-BANK-WEBHOOKS.md) | Amount/date/counterparty without exact reference is suggestion-only. |
| [UC-BNK-01](../docs/02-business/USE-CASES.md) | Actor FINANCE: exact-reference match or review suggestion → allocate amounts → validate totals → confirm. |
| [AC-BNK-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Exact-reference and suggestion states are distinguishable. |
| [SCR-BATCH-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | The allocation editor requires confirmation for suggestions. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Allocate bank receipt": Owner and Finance (`reconciliation:allocate_bank_receipt`, also held by ACCOUNTANT). |
| [FEAT-IMP-05](FEAT-IMP-05.md) / [FEAT-IMP-04](FEAT-IMP-04.md) | Staged bank lines keep amount, instant and a masked inbound payer name; staged carrier statement lines carry batch reference, report date, COD and fees. |

## Preconditions and dependencies

No `settlement_batches` or `bank_transactions` table exists yet: the batches are those of STAGED carrier statement imports (FEAT-IMP-04, merged) and the transactions are the lines of STAGED bank statement imports (FEAT-IMP-05, PASSed, not merged). This slice stacks on FEAT-IMP-05 and reads both staged sources; when promotion lands, suggestions move to the promoted rows.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — A1 suggests, it does not decide.** `GET /api/v1/bank-statements/imports/{import_id}/match-suggestions` computes suggestions for one STAGED import of the session shop on every read and stores nothing: no table, no link, no audit row. `requires_confirmation` is always `true`. Confirming or rejecting a suggestion (a recorded human decision with audit) is A2, so no suggestion can ever become a link without a person.
2. **D2 — Eligible lines.** Non-ERROR, non-duplicate CREDIT lines (complete by FEAT-IMP-05's CHECKs). A BLOCKED import is 409 `IMPORT_NOT_STAGED`.
3. **D3 — Amount.** A batch is suggested only when its net transfer equals the transaction amount exactly, in integer VND: the sum of the batch's COD minus the sum of its fees (`fee_total_vnd`), from the account's latest STAGED revision that carries the batch. A batch the carrier owes nothing on (net ≤ 0) can never equal an inbound amount. No tolerance: a short or over payment is FEAT-BNK-03's allocation question.
4. **D4 — Date.** The transaction's posting instant, as a Vietnam calendar date (UTC+07:00, no daylight saving), must be on the batch's last `reported_on` day or up to 14 days later. A payment cannot precede the statement it settles; two weeks covers the carriers' weekly and twice-weekly payout cycles with slack.
5. **D5 — Counterparty.** FEAT-IMP-05 keeps only the first character of each word of an inbound payer name. A fixed v1 table names each carrier's payer phrases (GHN: Giao Hang Nhanh; GHTK: Giao Hang Tiet Kiem; Viettel Post: Buu Chinh Viettel, Viettel Post; J&T: J&T Express); the counterparty is `MATCH` when the initials of one phrase appear as consecutive words of the masked name, `NO_MATCH` otherwise, `UNKNOWN` without a name. It only raises confidence (`HIGH` with a match, else `MEDIUM`); initials are a weak signal, which is why it never decides alone. Table lookups use `Object.hasOwn`.
6. **D6 — Batch identity and scope.** A batch is (carrier account, batch reference) over the shop's STAGED carrier statements, one row from the latest revision. Only accounts inside the caller's grants (the same `accountScope` as the carrier statement import) are read; out-of-scope batches are never queried, so no account, reference or count of them leaks. An empty scope reads no batch.
7. **D7 — Exact references stay exact; ranking.** A batch whose reference equals the line's transfer reference exactly belongs to the exact-reference match (FEAT-BNK-01) and is not offered as a suggestion, so the two states stay distinguishable (AC-BNK-01). Candidates are ordered HIGH first, then fewest days after the batch, then account id and reference in code-unit order; at most 5 per line with `candidates_truncated`.
8. **D8 — Permission and snapshot.** `reconciliation:allocate_bank_receipt`, the grant of the person who will confirm. A session without its own shop gets 403 before the import id is looked at. Read-only route: one RepeatableRead transaction re-reads the session (ACTIVE, not revoked, absolute expiry and the inactivity limit through `isSessionExpired`; 401 `SESSION_INVALID` with `next_action: LOGIN`), the user, permissions and grants with ordinary reads (no `FOR UPDATE`, which would deadlock with role deletion), then the import, lines and batches, so all agree. A malformed, unknown or foreign import id is the same 404 after authorization. Unexpected failures are 503 (retryable). Before the service runs, the shared `SessionGuard` looks up the session; a database connectivity failure there (`isDatabaseConnectivityError`) is mapped by the route's filter to the same retryable 503, as the RBAC boundary does; any other non-HTTP error before the service is a defect and stays FEAT-IMP-05's 500 `INTERNAL_ERROR`.
   *Session housekeeping (round 1 decision).* "Read-only" and AC-BNK-02-03 cover what this feature writes: no link, allocation, audit, import, line or batch row. They do not cover the app-wide `SessionGuard`, which on a request with a session that is still `ACTIVE` but past its absolute or inactivity limit persists `ACTIVE → EXPIRED` (`deviceSession.updateMany`, `session.service.ts:209`, BR-SESS-03/04 in FEAT-AUTH-06) and answers 401 `SESSION_INVALID`. Evidence: `apps/api/src/session/` is identical on base 53ced3d8 and origin/main 8e68ee76; that guard runs on 33 controllers with GET routes on origin/main, every one of which makes the same transition. The request is refused before the route runs, and the write records a state the session already has by rule. Skipping it on this route alone would change session behaviour outside this feature and is not done.
9. **D9 — Response and money.** Counts of eligible and suggested lines, then the first 100 suggested lines in row order (`lines_truncated`), each with transaction id, instant, amount, masked payer name and candidates (account, carrier, carrier statement import, reference, batch date, days after, counterparty, confidence). BIGINT amounts are converted only inside 0…MAX_SAFE_INTEGER; anything else fails closed with 500 `INTERNAL_ERROR` (not retryable). SQL is tagged `$queryRaw` with bound arrays.
10. **D10 — Transport.** The read takes no body: a route guard registered before every reader answers any GET body with the canonical 400 `NOT_ALLOWED` without reading it (`Content-Length: 00` is no body), and rewrites an undecodable import id (`%FF`) to a fixed unknown value so the guards answer 401/403 first and the service the canonical 404. Errors reuse FEAT-IMP-05's catch-all filter through a thin route filter that only adds the D8 connectivity 503. Responses are written with `res.end` and `Cache-Control: private, no-store` (no ETag, no 304).

### Slice A2 decisions (2026-12-04)

11. **D11 — Decision route and body.** `POST /api/v1/bank-statements/imports/{import_id}/match-suggestions/decisions` with a strict JSON body `{transaction_id, carrier_account_id, batch_ref, decision, reason_code}`: `decision` is `CONFIRM` or `REJECT`; `reason_code` is required for `REJECT` (`WRONG_BATCH`, `WRONG_PAYER`, `NOT_A_SETTLEMENT`, `OTHER`) and must be absent for `CONFIRM`. No free-text note, so nothing needs masking. Unknown or duplicated keys, a non-JSON media type or invalid UTF-8 are 400 `VALIDATION_ERROR` naming the field, never the value; more than 4 KiB is 413. The body is set aside unread by a route reader registered before the global JSON parser (FEAT-IMP-05 helper) and read only after the guards and the shop-session check; an undecodable import id (`%FF`) is rewritten to a fixed unknown value, so the answer is 401/403 first and the canonical 404 after authorization.
12. **D12 — Permission, lock and snapshot.** `reconciliation:allocate_bank_receipt`, the grant D8 names for the person who confirms (the FEAT-BNK-01 exact run writes links with the same grant). One READ COMMITTED transaction takes the shop lock (`merchants … FOR NO KEY UPDATE`, the lock of the exact run and of the unlink, so decisions, runs and unlinks of a shop never interleave), then re-checks the permission under lock (`lockAndAuthorizeActor`) and the session (`assertSession`, 401 `SESSION_INVALID` with `LOGIN`), as FEAT-BNK-01 A2.
13. **D13 — Only a current suggestion can be decided.** Under the lock the import must be the shop's and STAGED (else 404 / 409 `IMPORT_NOT_STAGED`), the line is the import's D2-eligible line with that `transaction_id` (else 404 `transaction_id`), and the account must be in the caller's grants (else the identical 404 `carrier_account_id`, so an out-of-scope account is indistinguishable from an unknown one). The candidate is recomputed with A1's batch read restricted to that account and A1's rules (D3–D7); when the named batch is not a current candidate (unknown reference, a newer revision changed its net, outside the window, an exact-reference batch) the answer is 409 `SUGGESTION_NOT_AVAILABLE`.
14. **D14 — Confirm creates a link of kind `SUGGESTED`.** Confirmation writes a row in FEAT-BNK-01's `bank_reference_matches` with `match_kind = SUGGESTED` and the batch's latest carrier statement import; the migration widens the A1 CHECK (and the unlink copy's CHECK) to `EXACT_REFERENCE` or `SUGGESTED`. Its unique keys keep one live link per line and per transaction, so a later exact run reports the line `ALREADY_MATCHED`, and a wrong confirmation is undone by FEAT-BNK-01's Finance-approver unlink. FEAT-BNK-01's link list and unlink views now report the stored kind instead of a constant, and the contract's `match_kind` enum gains `SUGGESTED`.
15. **D15 — Reject is recorded, and the read hides what was decided.** A rejection is a row in `bank_match_suggestion_rejections` keyed by (shop, line, account, batch reference) with the reason, who and when. From A2 the suggestion read omits lines that already have a live link of either kind (they no longer count as eligible) and omits rejected candidates; other candidates of the line stay.
16. **D16 — Idempotency and conflicts.** Confirming a line already linked as `SUGGESTED` to the same batch is a replay: 200 with the same link, `replayed: true`, nothing written. A line linked otherwise is 409 `LINE_ALREADY_LINKED` (confirm or reject). Rejecting the same candidate with the same reason is a replay (200, nothing written); with another reason, or confirming a rejected candidate, is 409 `SUGGESTION_REJECTED`. A unique-key race is 409 `CONFLICT` (retryable). Unexpected failures propagate to the route filter (connectivity 503, else 500).
17. **D17 — Audit with ids only.** One audit row per new decision, in the same transaction: `bank_reference_match.suggestion_confirmed` (entity the link) or `bank_match_suggestion.rejected` (entity the rejection), with the bank line, account and carrier statement import ids, the kind or the reason code, and the correlation id; no transaction id, batch reference, amount or payer name. Replays write no audit row.
18. **D18 — Bind review and acknowledgement to the selected account.** Display the full carrier account ID on every candidate, including candidates with the same carrier and batch reference, and confirm in a separate dialog naming the transaction, batch, account and credit amount. The GET must return the bank import ID requested by the page. A decision acknowledgement must match the selected transaction, carrier account, carrier statement import, batch, decision and rejection reason. If the write outcome is unknown, reload the suggestions for the bank import without automatically resending the decision or claiming success.

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-IMP-04 or FEAT-IMP-05 modules, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Suggest (merged, #872) | Read-only suggestion API, contract, AC-BNK-02-01…06. Module 542 production lines (service 167, rules 122, actor reader 88, route guard 77, controller 48, route filter 27, module 13), OpenAPI 150, no migration. Above the 400-line target as one cohesive endpoint whose guard and snapshot reader cannot ship separately. |
| A2 — Confirm or reject (this branch, `feat/feat-bnk-02-a2`) | Record a person's confirmation (creating a link of kind `SUGGESTED` next to FEAT-BNK-01's `EXACT_REFERENCE`) or rejection, with audit; hide lines already linked and rejected candidates (D11–D17, AC-BNK-02-07…11). One migration: widened link CHECKs and the rejection table. |
| A3 — Promoted sources | Read promoted `bank_transactions` and `settlement_batches` once FEAT-IMP-05 A3 and FEAT-IMP-04 A3 merge; versioned payer-name table per shop. |
| B — SCR-BATCH-01 (#1123 and D18 follow-up) | `/reconciliation/bank-statements/[id]/match-suggestions` displaying suggestions with amount/date/counterparty/confidence signals, explicit manual confirmation (`CONFIRM` without `reason_code`), structured rejection (`REJECT` with `reason_code`), unit + Chromium/AxeBuilder specs (AC-BNK-02-12…13). |

## In scope

`GET /api/v1/bank-statements/imports/{import_id}/match-suggestions`, its route guard, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

## Out of scope

Confirmation, rejection and links (A2), allocation amounts and short/over detection (FEAT-BNK-03), promotion, notifications, any schema change and any screen.

## Business rules and edge cases

- The tenant comes only from the session; only the shop's own lines and in-scope batches are read.
- 121 400 VND does not suggest a batch netting 121 401 VND; a transaction posted the day before the batch's last report, or 15 days after it, is not suggested.
- `2026-11-27T17:00:00Z` is 2026-11-28 in Vietnam and counts as day 0 for a batch reported on 2026-11-28.
- A line whose reference names a batch exactly gets no suggestion for that batch, but may get others.
- A payer `CONG TY GIAO HANG NHANH` (masked `C*** T*** G*** H*** N***`) is a counterparty match for GHN only.

## Constitution check

- [x] Every query filters by the session `merchant_id`; batches are read only for in-scope accounts.
- [x] Session, RBAC and permission guards on the route; session and grant re-read in the snapshot; cross-tenant negative test.
- [x] Money is integer VND, compared exactly, converted with a fail-closed range check.
- [x] Nothing is written; no fuzzy auto-match (BR-BNK-01).
- [x] Logs carry the class name only (shared filter).

## UI states

No UI in A1. Slice B (SCR-BATCH-01) covers suggestions, no suggestion, blocked import, forbidden, session expired and retryable errors.

## API, event and data impact

New operation `listBankMatchSuggestions` and schemas `BankMatchSuggestionCandidate`, `BankMatchSuggestionLine`, `BankMatchSuggestionList`, `BankMatchSuggestionListResponse`, exported from `@shipde/contracts`. No table, migration, outbox event or job.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-BNK-02-01 | A1. An inbound transaction's amount equals a batch's net transfer and it was posted within the window. | 200 with the batch as a candidate; HIGH when the masked payer names the carrier, MEDIUM otherwise or without a name; best first. | unit + integration, HTTP + PostgreSQL |
| AC-BNK-02-02 | A1. Another amount; posted before the batch day or after 14 days; the reference equals the batch reference exactly; an outbound line. | No suggestion for that batch; outbound lines are not eligible. | unit + integration |
| AC-BNK-02-03 | A1. Suggestions are read. | `requires_confirmation: true`; no link, audit or other feature row is written (the shared session guard's expiry housekeeping is outside, see D8). | unit + integration |
| AC-BNK-02-04 | A1. The caller's grants exclude an account. | That account's batches are never read or shown; an empty scope reads none. | unit + integration |
| AC-BNK-02-05 | A1. Expired session, no session, a role without the grant, another shop's import, a malformed or unknown id, a BLOCKED import, an out-of-range amount. | 401 SESSION_INVALID with LOGIN, 401, 403, 404, 404, 404, 409 IMPORT_NOT_STAGED, 500; canonical envelope. | unit + integration |
| AC-BNK-02-06 | A1. A request body, `Content-Length: 00`, an undecodable id. | Body is 400 NOT_ALLOWED unread; `00` is no body; `%FF` is 401 without a session and the canonical 404 with one. | unit + integration |
| AC-BNK-02-07 | A2. A person with the allocate grant confirms a current suggestion. | 200 `CONFIRM`; one `bank_reference_matches` row of kind `SUGGESTED` for the line and batch, one audit row with ids only; the suggestion read no longer lists the line; FEAT-BNK-01's views report `SUGGESTED`. | unit + integration |
| AC-BNK-02-08 | A2. A person rejects a current suggestion with a reason. | 200 `REJECT`; one rejection row with the reason, one audit row with ids only; the read omits that candidate and keeps the line's other candidates. | unit + integration |
| AC-BNK-02-09 | A2. The same decision again; a conflicting decision; a batch that is no longer a candidate. | Same-decision replay is 200 with nothing written; a line linked otherwise is 409 LINE_ALREADY_LINKED; a rejected candidate confirmed or rejected with another reason is 409 SUGGESTION_REJECTED; a stale or unknown batch is 409 SUGGESTION_NOT_AVAILABLE. | unit + integration |
| AC-BNK-02-10 | A2. Shop lock, permission removed before the lock, expired session, another shop's import, an unknown line, an out-of-scope account, a BLOCKED import. | The shop lock is taken first; 403, 401 SESSION_INVALID with LOGIN, 404, 404 `transaction_id`, 404 `carrier_account_id`, 409 IMPORT_NOT_STAGED; nothing written. | unit + integration |
| AC-BNK-02-11 | A2. A malformed body; a reason with CONFIRM; no reason with REJECT; an oversized body; an undecodable import id. | 400 VALIDATION_ERROR naming fields, never values; 413; the body is read only after the guards; `%FF` is 401 without a session and 404 with one. | unit + integration |
| AC-BNK-02-12 | B. An accountant reviews suggestions on `/reconciliation/bank-statements/[id]/match-suggestions`, confirms or rejects with reason code; forbidden and unauthenticated calls are handled safely. | Renders signals (`HIGH`/`MEDIUM`, counterparty, days after batch) with `requires_confirmation: true` banner, sends `CONFIRM` omitting `reason_code` and `REJECT` with `reason_code`, reloads cleanly, passes AxeBuilder; 403/401 never echo raw server text. | unit + Chromium interaction + AxeBuilder |
| AC-BNK-02-13 | B follow-up. Two carrier accounts share the same batch and ranking. The accountant reviews one account, or the server returns an otherwise valid response with the wrong identity. | Full account IDs distinguish the rows. Opening or cancelling confirmation sends no POST; explicit confirmation sends the intended account only. Wrong-import reads are hidden and mismatched decision acknowledgements reload the scoped list without a repeat POST or success notice. | unit + Chromium interaction + AxeBuilder |

## Task breakdown

- [x] T01 — Record D1–D10 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D11–D17 and the A2 matrix (AC-BNK-02-07…11).
- [x] T06 — Implement the decision route, migration and contract; unit rows GREEN.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-BNK-02 --file docs/product-spec/work-items/FEAT-BNK-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/bank-match-suggestions/bank-match-suggestions.unit.spec.ts src/bank-match-suggestions/bank-match-suggestions.supertest.spec.ts
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/bank-match-suggestions/bank-match-suggestions.controller.ts:27` — route, guards, permission and the shop-session check before the import id.
- `apps/api/src/bank-match-suggestions/bank-match-suggestions.service.ts:42` — RepeatableRead snapshot, import checks and eligible lines; `batches` at line 136 (latest STAGED revision, net transfer and date per in-scope batch, amount filter after the revision is chosen); `safeVnd` at line 26.
- `apps/api/src/bank-match-suggestions/suggestion-actor.ts:20` — non-locking session, user, permission and scope reads.
- `apps/api/src/bank-match-suggestions/suggestion-rules.ts:91` — amount, window, exact-reference exclusion and ranking (pure); `counterpartySignal` at line 76.
- `apps/api/src/bank-match-suggestions/suggestion-route-guard.ts:52` — body refusal and `%FF` rewrite.
- `apps/api/src/bank-match-suggestions/suggestion-exception.filter.ts:12` — D8 connectivity 503 before the service, then FEAT-IMP-05's filter.
- A2 `apps/api/src/bank-match-suggestions/decision.service.ts` — D12 lock, grant and session; D13 import, line, scope and the recomputed candidate; D16 replay and 409s; D14 SUGGESTED link, D15 rejection, D17 audit.
- A2 `apps/api/src/bank-match-suggestions/decision-input.ts` / `decision-body-parser.ts` — D11 strict body and the set-aside reader with the `%FF` rewrite.
- A2 `apps/api/src/bank-match-suggestions/suggestion-batches.ts` — A1's batch read, moved unchanged so the decision reuses it; `bank-match-suggestions.service.ts` hides linked lines and rejected candidates (D15).
- A2 `prisma/migrations/20261206220000_feat_bnk_02_suggestion_decisions/migration.sql` — widened link CHECKs and `bank_match_suggestion_rejections`.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/bank-match-suggestions/bank-match-suggestions.unit.spec.ts` — 7 pass.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BNK-02-02 | `apps/api/src/bank-match-suggestions/bank-match-suggestions.unit.spec.ts` | RED with the 14-day upper bound removed: a transaction 15 days after the batch is suggested (AC-BNK-02-02 fails). RED with the exact-reference exclusion removed: the exactly named batch is offered (AC-BNK-02-02 fails). GREEN: pass. |
| AC-BNK-02-04 | same | RED with the scope filter dropped from the account read: an out-of-scope account's batches are queried (AC-BNK-02-04 fails). GREEN: pass. |
| D8 (round 1) | same | RED with the route filter's connectivity mapping disabled: a P1001 raised by `SessionGuard`'s session lookup answers 500 `INTERNAL_ERROR` (expected 503). GREEN: 503 `SERVICE_UNAVAILABLE` retryable; a non-connectivity defect stays 500; 401 `SESSION_INVALID` passes through with `next_action: LOGIN`. |
| AC-BNK-02-01, 03, 05, 06 | same | GREEN: ranking and signals, no feature-row writes (session expiry housekeeping excepted, D8), ordered denials and fail-closed amount, route guard. |
| AC-BNK-02-07…11 | `apps/api/src/bank-match-suggestions/decision.unit.spec.ts`, `bank-match-suggestions.unit.spec.ts` (read filter) | `bun test` from `apps/api`: 5 + 8 pass. RED with the account scope check disabled: an out-of-scope account is read and decided (AC-BNK-02-10 fails). RED with the rejection filter disabled in the read: the rejected candidate is listed (AC-BNK-02-07/08 fails). GREEN: pass. |
| AC-BNK-02-07…11 | `apps/api/src/bank-match-suggestions/bank-match-suggestions.supertest.spec.ts` (A2 tests appended) | Written and type-checked with a temporary tsconfig; not run locally (no database). Manifest `apps/api/test-manifest/1411-bank-match-decisions.txt`. |
| AC-BNK-02-01…06 | `apps/api/src/bank-match-suggestions/bank-match-suggestions.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Codex review record

- Round 1: CHANGES_REQUIRED (Codex, head 701efd3b). P1 expired-session GET writes `deviceSession.updateMany`: verified as the app-wide `SessionGuard` housekeeping, unchanged from origin/main; resolved by the evidenced D8 decision and the precise AC-BNK-02-03 wording, no session change. P1 database failure in session validation is 500, not D8's 503: verified; fixed with `SuggestionExceptionFilter` (connectivity errors to 503), RED→GREEN unit row above.
- Round 2: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Suggestions read staged lines until both promotions exist (A3, needs the promoted sources of #961; not built in A2). From A2 a suggestion is confirmed into a `SUGGESTED` link or rejected with a reason; a rejection cannot be withdrawn in A2 (a later slice may add it), and a confirmed link is undone with FEAT-BNK-01's unlink. Payer names are matched by initials only, because FEAT-IMP-05 stores nothing more; the v1 table is code, not per-shop data. Amounts must be equal: partial or combined payments are not suggested (FEAT-BNK-03). Suggestions are recomputed on every read, bounded by one import's lines and the shop's in-scope batches with a matching amount. The HTTP + PostgreSQL suite was not executed locally. The PR diff includes FEAT-IMP-05 until that branch merges.

## Gợi ý ghép: cập nhật giao diện (2026-12-10)
- Reuse the console header, stat cards, filter bar and stacked candidate rows; the confidence filter only narrows the received list.
- Keep D18’s full account references and the explicit transaction, batch, account and credit amount check before confirmation.
- Localize status and rejection copy; preserve permission, request and acknowledgement contracts and cover mobile filtering in the existing interaction spec.
