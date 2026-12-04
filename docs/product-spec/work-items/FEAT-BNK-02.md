# FEAT-BNK-02 — Suggested match of bank receipts to carrier settlement batches

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-BNK-02` |
| Feature ID | `FEAT-BNK-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 112, S09, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on the PASSed, unmerged `FEAT-IMP-05` A1 (`feat/feat-imp-05-a1` at `53ced3d8`, bank statement lines, merged with main `7f5cedcd`), which carries the merged `FEAT-IMP-04` A1 carrier statement batches. Independent of the unmerged `FEAT-BNK-01` exact-reference links. Uses merged sessions and RBAC (`FEAT-RBAC-01`) and the carrier account scope filter (`FEAT-CAR-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A loose match taken as a settled receipt would prove that a carrier paid money it did not pay (BR-BNK-04), and a suggestion naming another shop's or an out-of-scope account's batch leaks settlement data. |
| Allowed paths | `apps/api/src/bank-match-suggestions/**`, one import and one module line in `apps/api/src/app.module.ts`, the route guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1410-bank-match-suggestions.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-bnk-02-a1` |
| Implementation checkout | `.worktrees/bnk02` from `feat/feat-imp-05-a1` `53ced3d8` |
| Pull Request | pending, proposed title `[FEAT-BNK-02] Slice A1: suggest carrier batches for a bank receipt by amount, date and payer, for a person to confirm` |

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

## Author boundary

Claude authors the plan and Slice A1 only. Codex reviews independently. No change to the FEAT-IMP-04 or FEAT-IMP-05 modules, `.github/`, gate configs or the lockfile.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Suggest (this branch) | Read-only suggestion API, contract, AC-BNK-02-01…06. Module 542 production lines (service 167, rules 122, actor reader 88, route guard 77, controller 48, route filter 27, module 13), OpenAPI 150, no migration. Above the 400-line target as one cohesive endpoint whose guard and snapshot reader cannot ship separately. |
| A2 — Confirm or reject | Record a person's confirmation (creating a link of kind `SUGGESTED` next to FEAT-BNK-01's `EXACT_REFERENCE`) or rejection, with audit; hide lines already linked. |
| A3 — Promoted sources | Read promoted `bank_transactions` and `settlement_batches` once FEAT-IMP-05 A3 and FEAT-IMP-04 A3 merge; versioned payer-name table per shop. |
| B — SCR-BATCH-01 | Show suggestions with their signals and confirm or reject them. |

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

## Task breakdown

- [x] T01 — Record D1–D10 and the A1 matrix.
- [x] T02 — Write the unit tests and observe causal RED.
- [x] T03 — Implement module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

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

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/bank-match-suggestions/bank-match-suggestions.unit.spec.ts` — 7 pass.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-BNK-02-02 | `apps/api/src/bank-match-suggestions/bank-match-suggestions.unit.spec.ts` | RED with the 14-day upper bound removed: a transaction 15 days after the batch is suggested (AC-BNK-02-02 fails). RED with the exact-reference exclusion removed: the exactly named batch is offered (AC-BNK-02-02 fails). GREEN: pass. |
| AC-BNK-02-04 | same | RED with the scope filter dropped from the account read: an out-of-scope account's batches are queried (AC-BNK-02-04 fails). GREEN: pass. |
| D8 (round 1) | same | RED with the route filter's connectivity mapping disabled: a P1001 raised by `SessionGuard`'s session lookup answers 500 `INTERNAL_ERROR` (expected 503). GREEN: 503 `SERVICE_UNAVAILABLE` retryable; a non-connectivity defect stays 500; 401 `SESSION_INVALID` passes through with `next_action: LOGIN`. |
| AC-BNK-02-01, 03, 05, 06 | same | GREEN: ranking and signals, no feature-row writes (session expiry housekeeping excepted, D8), ordered denials and fail-closed amount, route guard. |
| AC-BNK-02-01…06 | `apps/api/src/bank-match-suggestions/bank-match-suggestions.supertest.spec.ts` | Written and type-checked with a temporary tsconfig; not run locally (no database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Codex review record

- Round 1: CHANGES_REQUIRED (Codex, head 701efd3b). P1 expired-session GET writes `deviceSession.updateMany`: verified as the app-wide `SessionGuard` housekeeping, unchanged from origin/main; resolved by the evidenced D8 decision and the precise AC-BNK-02-03 wording, no session change. P1 database failure in session validation is 500, not D8's 503: verified; fixed with `SuggestionExceptionFilter` (connectivity errors to 503), RED→GREEN unit row above.
- Round 2: pending.

## PR receipt metrics

Recorded in the PR receipt after merge: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

Suggestions read staged lines until both promotions exist (A3). They cannot be confirmed or rejected yet (A2), and a line already linked by FEAT-BNK-01 (unmerged) is still listed until A2 hides linked lines. Payer names are matched by initials only, because FEAT-IMP-05 stores nothing more; the v1 table is code, not per-shop data. Amounts must be equal: partial or combined payments are not suggested (FEAT-BNK-03). Suggestions are recomputed on every read, bounded by one import's lines and the shop's in-scope batches with a matching amount. The HTTP + PostgreSQL suite was not executed locally. The PR diff includes FEAT-IMP-05 until that branch merges.
