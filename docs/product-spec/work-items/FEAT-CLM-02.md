# FEAT-CLM-02 — Gather the evidence a shop already holds for a claim

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLM-02` |
| Feature ID | `FEAT-CLM-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 120, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged claim policy evidence vocabulary (`FEAT-CLP-01` A1 #723), return evidence uploads (`FEAT-COM-06` A1), sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order read scope rule (`FEAT-SRC-01`), the non-locking actor re-read (`FEAT-ADR-02`) and the foundation `claims`, `return_records`, `shipment_events`, `discrepancies` and `statement_rows` tables. `FEAT-CAS-01` (cases) is not merged; nothing here imports it. Slice A2 uses the merged effective policy resolver (`FEAT-CLP-01` A3 #904, `resolveEffectiveClaimPolicy`) and the merged local-day helper of `FEAT-CLM-01` A1 (`localDate`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2 and Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A leaked checklist reveals another shop's or another warehouse's returns and statements; evidence shown under the wrong claim misleads a claim filing. Read-only: no write, no carrier call, no file content. |
| Allowed paths | B: `apps/web/src/features/claim-evidence/**`, `apps/web/src/features/claim-submit/ClaimCaseScreen.tsx` (mount the section), `apps/web/src/tests/claim-evidence-*.ts` (three tests and their shared fixture), this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/claim-evidence/**`, one import and one module line in `apps/api/src/app.module.ts`, the path and body guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/920-claim-evidence.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-clm-02-b` |
| Implementation checkout | `.worktrees/clm02b` from main `8bf873a9` (Slice B) |
| Pull Request | Slice A1 #823 (`feat/feat-clm-02-a1-evidence-checklist`) and Slice A2 #930 (`feat/feat-clm-02-a2`), merged. Slice B pending, proposed title `[FEAT-CLM-02] Slice B: see on the claim screen which evidence the claim has and which the policy still needs`. |

## Business outcome

Before filing a claim, a finance user sees, for each item of the carrier evidence checklist, which records ShipDe already holds for that claim: return receipt photos, the delivery event and the carrier statement line. Missing items are visible at once, so nobody searches by hand. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CLM-02 Evidence checklist/package: auto-assemble available evidence. |
| [Business rules, BR-CLM-02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Automatic submission needs complete evidence; this slice reports what is present. |
| [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md) | Steps 1–2: evidence checklist for the claim. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Verify/submit claim" (`claim:verify_submit`): gather documents and photos for a claim. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/claims` resource group, session-derived tenant, canonical errors. |

## Preconditions and dependencies

`claims` exists on main with a shipment and an optional discrepancy, but no API reads it. The claim policy codes (seven evidence items) are on main; an approved, effective policy is not (FEAT-CLP-01 A2/A3), so A1 reports every code and does not mark which ones a policy requires. Slice A2: FEAT-CLP-01 A3 (#904) is merged, so the approved policy in force can now be read for a carrier, category and local day.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author (Claude) decided the following on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Authorization.** `claim:verify_submit` (OWNER, ACCOUNTANT, FINANCE) is checked by the guard and re-read inside one RepeatableRead snapshot with ordinary reads (`readShopActor`: session status, expiry and inactivity; the user's live role and its permissions; each read pinned to the shop, D7). No FOR UPDATE on a read. A session ended after the guard is 401 `SESSION_INVALID` with `next_action: LOGIN`; a session without a shop is 403 before the id is read.
2. **D2 — Visibility.** A claim is visible when its shipment passes the merged order read rule (`orderInScope` on `orderOrigin`) and every branch or warehouse the claim itself names is granted; tenant-wide search (`search:tenant_wide`) widens the shipment rule only, never a dimension the claim or an evidence record names. A claim whose shipment belongs to another shop is refused. Foreign, missing, out-of-scope and malformed ids give the same 404 `RESOURCE_NOT_FOUND`. Each evidence record that names its own branch or warehouse (return warehouse, upload, statement, and the discrepancy that points at a statement row) is shown only when that is granted too.
3. **D3 — What counts as which code.** `RETURN_RECEIPT_PHOTO`: active, unexpired, not deleted `RETURN` uploads whose entity id is exactly the return's id (the stored lowercase UUID, no case folding; only when no other return of the shop has that id as its tracking code) or its tracking code (only when no other return of the shop shares that code or has it as its id). An ambiguous reference counts for neither return, so one upload never appears under two claims (round 3), plus the return record when it holds stored receipt photos. `DELIVERY_PROOF`: DELIVERED tracking events of the shipment. `CARRIER_STATEMENT`: statement rows of the shop matched to the shipment, plus the row behind the claim's own discrepancy when that discrepancy is visible. `PACKING_PHOTO`, `PACKING_VIDEO`, `INVOICE` and `CORRESPONDENCE` have no stored source on main and are always unavailable; their uploads are a later slice.
4. **D4 — Route hygiene.** A path guard registered first in `applyBodyParsers` turns an undecodable id (`%FF`) into a fixed unknown id, so the request still meets 401/403 first and then the canonical 404 (Express would otherwise answer its own 400 quoting the value). A body guard before the global JSON parser answers any GET body (a transfer coding or a non-zero decimal Content-Length; `00` is empty) with the canonical 400 `NOT_ALLOWED`.
5. **D5 — Bounded and stable.** At most 20 sources per code, newest first (ties by kind and id); `truncated` says more exist. Branch and warehouse scope is part of each upload and statement query (the granted ids and the codes that resolve to them, `recordScopeWhere`) before its 21-row limit, so a hidden record never displaces a visible one and `truncated` is exact.
6. **D6 — Output and errors.** Only kind, record id and time are returned: no file name, storage key, link, checksum, amount or content. The 200 is written with `res.end` and `Cache-Control: private, no-store`, so no ETag can hide new evidence. The merged `OrderErrorFilter` writes every error as the canonical envelope with `meta.correlation_id`. Nothing is written (no audit row, no `evidence_pack_url`).
7. **D7 — Tenant pinning (round 1).** Every tenant-owned read carries the session's `merchant_id`: the session (`device_sessions.merchant_id`), the user, a custom role, the claim together with its shipment relation (`shipment: { merchant_id }`), the scope rows, the return, uploads, the discrepancy, and statements; events are joined to the shop's shipment. System roles are platform rows and are read by code, as RBAC does. The shared `readActorPermissions` is no longer used here.
8. **D8 — Which policy applies (A2).** The carrier is the claim's shipment `carrier_code`, the category is the claim's `claim_type` (exactly one of LOST, DAMAGED, FEE, COD) and the day is the Asia/Ho_Chi_Minh local day the claim was created (`localDate(claims.created_at)`), so the requirement set of a claim does not move while it is being prepared. The policy is read with the merged `resolveEffectiveClaimPolicy` inside the same RepeatableRead snapshot, pinned to the session `merchant_id`; only an APPROVED version whose inclusive effective range holds that day counts (drafts, versions under review and rejected never do).
9. **D9 — Overlay and verdict (A2).** Each item gains `required` (the policy lists the code). `completeness.verdict` is `COMPLETE` when every required code is available, else `INCOMPLETE` with `missing` (the required codes not available, in checklist order). When no policy can apply the read still answers 200 with every item `required: false` and verdict `UNKNOWN` plus one reason: `NO_APPROVED_POLICY` (the resolver's 422 RULE_NOT_APPROVED), `POLICY_CONFLICT` (its 409 CONFLICT), `UNSUPPORTED_CLAIM_TYPE` (a claim type outside the four categories), `UNSUPPORTED_CARRIER` (a carrier outside the claim policy carrier list) or `POLICY_UNREADABLE` (a stored requirement outside the seven codes; never guessed as satisfied). Any other error still fails the read. `completeness.policy` is the version's id, number and effective range (no source text, deadline or reviewer); `policy_day` is the local day used.
10. **D10 — Verdict over visible evidence (A2).** The verdict counts only the records this reader may see (D2, D5): a scoped reader may see `INCOMPLETE` where a tenant-wide reader sees `COMPLETE`. Truncation does not affect it (one visible source makes a code available). The verdict is information for the person preparing the claim; nothing is submitted, stored or gated by it here, and automatic submission (BR-CLM-02) must recompute it.
11. **D11 — Slice B is the evidence section of SCR-CASE-01.** The claim screen `/claims/cases/{id}` (FEAT-CLM-03 Slice B) gets a "Bằng chứng khiếu nại" section between the submission section and the carrier tracking section. It reads `GET /api/v1/claims/{id}/evidence` once on mount and on the user's reload action, through the merged claim-policy `sessionRequest` (no body, no query, `Authorization` bound to the stored session and shop), so nothing is sent for, and no answer is used from, a session another tab replaced. Leaving the screen or a newer read aborts the older one. The section only reads: nothing is uploaded, stored or submitted from it, and the submission section does not depend on its verdict (D10).
12. **D12 — Strict decoding.** A 200 is used only when it matches `ClaimEvidenceChecklistResponse` exactly and is self-consistent: closed `data`, `meta`, item, source, completeness and policy objects; `data.claim_id` equal to the requested id; the seven codes exactly once in the fixed checklist order; each source a published kind, a UUID and a strict RFC 3339 time; at most 20 sources per item; `available` exactly when an item has a source and `truncated` only with 20 sources; `available_count` equal to the available items; `meta.evaluated_at` a strict RFC 3339 time. Completeness: `UNKNOWN` exactly when `reason` is set and `policy` is null, and then nothing is required, `required_count` is 0 and `missing` is empty; otherwise `required_count` equals the required items, `missing` is exactly the required unavailable codes in checklist order and the verdict is `COMPLETE` exactly when `missing` is empty; `policy_day` and the policy range are real calendar days with `effective_to` null or not before `effective_from`, and the version a positive integer. Anything else is an off-contract answer.
13. **D13 — Outcomes.** As FEAT-CLM-04 D16, through its shared `correlationOf`: 200 on contract shows the section; 403 "forbidden" and 404 "not found" lock it with no reload; a 401 for the still-stored session signs out through the screen's existing handler, which carries the 401's lookup code across AppShell's remount in the merged module-memory session handoff (`claim-submit/session-handoff.ts`); a replaced session asks to reload the page; every other answer (400, 5xx, any other status, a network error, an off-contract 200) is "could not load, try again" and the reload sends the same GET. Server `error.message` text is never shown.
14. **D14 — What the section shows.** First the verdict: `COMPLETE` says the claim has every piece of evidence the applied policy requires, with the policy version and its effective range; `INCOMPLETE` names the missing codes in Vietnamese, in checklist order; `UNKNOWN` says no requirement could be checked and why, one Vietnamese line per reason. Each verdict line says it counts only the evidence this user may see (D10). Then the seven items in checklist order, each with its Vietnamese name (the merged claim-policy `EVIDENCE_LABEL`), "Bắt buộc" when required, "Đã có" or "Chưa có", and its sources newest first as kind, a short record id and the time in Vietnam time; a truncated item says only the 20 newest records are shown. The four codes with no stored source on main (packing photo and video, invoice, correspondence) say ShipDe does not store them yet. When no item is available, one line says no evidence is stored for the claim yet. `meta.evaluated_at` is shown as the time the checklist was read. No file name, link or content exists in the answer, so none is shown.

## Author boundary and scope

In scope: `GET /api/v1/claims/{id}/evidence` with D1–D7, its OpenAPI operation and `ClaimEvidence*` schemas with generated types, unit specs and an HTTP + PostgreSQL spec.

Slice A2 in scope: D8–D10 on the same route, the `required` item field and the `ClaimEvidenceCompleteness` schema, unit specs and HTTP + PostgreSQL cases.

Slice B in scope: the read-only evidence section of SCR-CASE-01 (D11–D14) with loading, loaded (complete, incomplete, unknown, all-missing), forbidden, not-found, session-expired, replaced-session and retryable-error states; unit specs.

Out of scope: packing, invoice and correspondence uploads, building and downloading the ZIP package, storing `evidence_pack_url` (Slice A3), opening an evidence record from the section, and any carrier call.

## Business rules and edge cases

- The tenant is the session's; every read filters by its `merchant_id`, and event and statement rows are joined to the shop's shipment and statement.
- A return record without photos proves nothing and is not listed.
- Deleted, archived or expired uploads are not listed.
- A tracking code shared by two returns of the shop matches no upload by code (only by return id), so evidence never lands under the wrong claim.
- A return id that another return of the shop holds as its tracking code, in any case, matches no upload by id: an upload stored as `upper(B.id)` for return A is never B's evidence, and an upload stored as `B.id` when A's code is `B.id` belongs to neither.

## API, event and data impact

New read operation `getClaimEvidence` and schemas `ClaimEvidenceSource`, `ClaimEvidenceItem`, `ClaimEvidenceChecklist`, `ClaimEvidenceChecklistResponse`; generated types exported from `@shipde/contracts`. No migration, event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/claim-evidence/claim-evidence.controller.ts:28` — route, guards, shop session check, no-ETag write.
- `apps/api/src/claim-evidence/claim-evidence.service.ts:57` — snapshot, claim scope, source queries.
- `apps/api/src/claim-evidence/claim-evidence-scope.ts:22` — shop-pinned actor re-read, record visibility and the in-query scope filter.
- `apps/api/src/claim-evidence/claim-evidence-view.ts:74` — code mapping, order and truncation.
- `apps/api/src/claim-evidence/claim-evidence-guards.ts:30` — path and body guards.
- `docs/product-spec/contracts/openapi.yaml:3466` — `/claims/{id}/evidence` and `ClaimEvidence*` schemas.
- `apps/api/src/claim-evidence/claim-evidence-policy.ts` — A2: policy lookup for the claim (D8) and the required overlay with its verdict (D9).
- `apps/web/src/features/claim-evidence/evidence-decode.ts:1` — B strict decoding of `ClaimEvidenceChecklistResponse` (D12).
- `apps/web/src/features/claim-evidence/evidence-api.ts:1` — B request and outcome per answer (D11, D13).
- `apps/web/src/features/claim-evidence/evidence-view.ts:1` — B verdict, item and source lines (D14).
- `apps/web/src/features/claim-evidence/ClaimEvidencePanel.tsx:1` — B section and its states, mounted by `claim-submit/ClaimCaseScreen.tsx`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CLM-02-01 | A1. A claim whose shipment has return photos and uploads, a DELIVERED event and a matched statement row. | 200 with the seven codes in policy order; each stored record under its code with kind, id and time only; no file name or link. | unit + integration, HTTP + PostgreSQL |
| AC-CLM-02-02 | A1. A claim with nothing stored, or a return without photos. | Every code unavailable with no sources. | unit + integration |
| AC-CLM-02-03 | A1. More than 20 records for one code. | 20 newest shown, `truncated` true. | unit |
| AC-CLM-02-04 | A1. A scoped reader, another shop's owner, unknown and malformed ids. | Out-of-scope, foreign, unknown and malformed ids give the same 404; every read is pinned to the shop. | unit + integration |
| AC-CLM-02-05 | A1. No session, a role without `claim:verify_submit`, a revoked session. | 401, 403 before the claim is read, 401 `SESSION_INVALID` with LOGIN; canonical envelope with correlation id. | unit + integration |
| AC-CLM-02-06 | A1. An undecodable id and a GET with a body. | Canonical 404 (401 without a session) and canonical 400 `NOT_ALLOWED`. | unit + integration |
| AC-CLM-02-07 | A2. The shop has an approved policy in force for the claim's carrier, category and day. | Each code the policy lists is `required`; verdict `COMPLETE` when all are available, else `INCOMPLETE` with the missing codes in checklist order; the policy id, version and range are returned. | unit + integration |
| AC-CLM-02-08 | A2. No approved policy, two overlapping approved versions, a claim type or carrier outside the policy vocabulary, or a stored requirement outside the seven codes. | 200, the A1 checklist unchanged, every item `required: false`, verdict `UNKNOWN` with the matching reason. | unit + integration |
| AC-CLM-02-09 | A2. Policies of another shop, a draft or rejected version, a version whose range ends the day before, and a claim created at 17:30 UTC. | Only the shop's own APPROVED version is read; the day is the local day of creation (17:30 UTC is the next local day). | unit + integration |
| AC-CLM-02-10 | B. The section reads a claim whose policy requires three codes with one missing, one with every required code present, and one with nothing stored. | "Còn thiếu" naming the missing code; "Đủ bằng chứng" with the policy version and range; each item's required and present marks, its sources newest first with kind, short id and Vietnam time, the truncation notice; the four unstored codes say so; the all-missing line. | unit |
| AC-CLM-02-11 | B. Verdict `UNKNOWN` for each of the five reasons. | One Vietnamese line per reason, nothing marked required, the A1 checklist still shown. | unit |
| AC-CLM-02-12 | B. An off-contract 200 (extra key, another claim id, a code missing or out of order, more than 20 sources, `available` without a source, a wrong count, a verdict that contradicts the items, an invalid time or day), 400, 500, a network error. | "Could not load, try again" with the lookup code; the reload sends the same GET; server text never shown. | unit |
| AC-CLM-02-13 | B. 403, 404, a 401 for the stored session, a session another tab replaced. | Forbidden and not-found lock the section without reload; 401 signs out with its lookup code; replaced asks to reload the page. | unit |

## UI states

No UI in A1 or A2. Slice B (D11–D14) adds the evidence section of SCR-CASE-01 at `/claims/cases/{id}`:

| State | Shown | Actions |
|---|---|---|
| Loading | Skeleton with an accessible label | None |
| Loaded, complete / incomplete / unknown | Verdict line, seven items with required and present marks and their sources, read time | Reload |
| All missing | "No evidence stored for this claim yet" above the seven items | Reload |
| Forbidden (403) / not found (404) | Locked message with the lookup code | None |
| Session expired (401) | The screen's sign-in panel with the lookup code | Sign in |
| Replaced session | "Reload the page" with the lookup code | None |
| Could not load | Message with the lookup code; server text hidden | Try again (same GET) |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Available evidence (merged #823) | Read API, contract, AC-01…06. About 350 production lines including the contract. |
| A2 — Required versus present (this branch) | Overlay the approved effective policy's required codes and a completeness verdict (D8–D10, AC-07…09). About 150 production lines including the contract. |
| A3 — Package | Claim-scoped uploads for packing, invoice and correspondence; build the ZIP package and store its reference. |
| B — Screen (this branch) | SCR-CASE-01 evidence section, read-only, D11–D14, AC-10…13. About 450 production lines in `apps/web/src/features/claim-evidence/`. A3's uploads and package later add their own controls to this section. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D8–D10 and the A2 matrix (AC-07…09).
- [x] T06 — Implement the A2 overlay and contract; unit rows GREEN.
- [x] T07 — Record D11–D14 and the B matrix (AC-10…13).
- [x] T08 — B section with unit rows GREEN.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Nothing sensitive is returned or logged: ids and times only.
- [x] No money field is returned; no external call; no write.

## Verify & RED

AC-CLM-02-10 uses the product name “Ship Dễ” in the notice for unstored evidence types. The view assertion failed on the earlier spelling. Chromium checked the notice on all four applicable evidence types and reloaded the same checklist by keyboard on the production route at 1440px and 390px.

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-evidence/claim-evidence.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CLM-02-04 | `apps/api/src/claim-evidence/claim-evidence.unit.spec.ts` | RED with the shipment `orderInScope` check removed: the other warehouse's claim returned 200 instead of 404. GREEN: pass. |
| AC-CLM-02-02 | `apps/api/src/claim-evidence/claim-evidence.unit.spec.ts` | RED with the photo count check removed: a return without photos made one code available. GREEN: pass. |
| AC-CLM-02-01…06 | `apps/api/src/claim-evidence/claim-evidence.unit.spec.ts` | GREEN: 7 of 7 pass (round 0). |
| AC-CLM-02-04 (round 1, P1 1) | `apps/api/src/claim-evidence/claim-evidence-scope.unit.spec.ts` "tenant-wide search never opens…" | RED at `0332d847`: a tenant-wide reader granted HN-01 read a claim naming HCM-01 (200). GREEN: 404. |
| AC-CLM-02-04 (round 1, P1 2) | same file, "a discrepancy in a hidden warehouse…" | RED at `0332d847`: an unscoped statement row reached the checklist through an HCM-01 discrepancy. GREEN: unavailable; an HN-01 discrepancy still supplies it. |
| AC-CLM-02-03 (round 1, P1 3) | same file, "hidden records never crowd…" | RED at `0332d847`: 21 newer HCM-01 statement rows and uploads hid the granted one (`CARRIER_STATEMENT` and `RETURN_RECEIPT_PHOTO` empty). GREEN: the granted record shown, `truncated` false. |
| AC-CLM-02-01 (round 1, P1 4) | same file, "a tracking code that is another return id…" | RED at `0332d847`: an upload stored under return B's id also counted for return A whose tracking code equals it. GREEN: not counted; a code no other return holds still matches. |
| AC-CLM-02-04 (round 1, P1 5) | same file, "every tenant read is pinned…" | RED at `0332d847`: the session lookup carried no `merchant_id`. GREEN: session, user, custom role, claim + shipment relation, return, scope rows and statements all carry the shop. |
| AC-CLM-02-01…06 | both unit spec files | GREEN (round 1): 11 of 11 pass. |
| AC-CLM-02-01 (round 3, P1) | `claim-evidence-scope.unit.spec.ts` "an upload whose reference is ambiguous between a code and an id…" | RED at `16c3bf97` (Bun harness, no local Node): return A's tracking code is `upper(B.id)` and an upload stored under it counted as B's `RETURN_RECEIPT_PHOTO` (case-insensitive id match). With the id match made exact only, the second case stayed RED: A's code equal to `B.id` still gave B the upload. GREEN after the fix: neither counted; the exact unambiguous id still matches. Both unit spec files 12 of 12. |
| AC-CLM-02-08, 09 (A2) | `apps/api/src/claim-evidence/claim-evidence-policy.unit.spec.ts` | RED (Bun harness) with the policy day taken as the UTC day and the unreadable-code check removed: a claim created at 17:30 UTC picked the version for the previous day, and a policy listing an unknown code gave a verdict instead of UNKNOWN (3 of 5 pass). GREEN: 5 of 5. |
| AC-CLM-02-12 (B) | `apps/web/src/tests/claim-evidence-decode.test.ts` | RED (Bun) with the decoder's `available` check loosened to any boolean: an item marked available with no source was shown ("available without source"). RED with the `missing` recomputation removed: a verdict naming a code the items do not miss was shown. GREEN: both refused. |
| AC-CLM-02-10…13 (B) | `apps/web/src/tests/claim-evidence-decode.test.ts`, `claim-evidence-outcome.test.ts`, `claim-evidence-view.test.ts` | GREEN: 3 + 3 + 2 pass (`bun test`, from `apps/web`); the claim-submit and claim-tracking web tests still pass. |
| AC-CLM-02-07…09 (A2) | `claim-evidence-policy.unit.spec.ts`, plus A1 `claim-evidence.unit.spec.ts` and `claim-evidence-scope.unit.spec.ts` | GREEN: 5 + 4 + 8 pass (`bun test`, from `apps/api`). |
| AC-CLM-02-01, 02, 04…06 | `apps/api/src/claim-evidence/claim-evidence.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/920-claim-evidence.txt` for the isolated gate. A2 adds one case for AC-CLM-02-07…09 (no policy, another shop's and a draft, an approved version, a conflict), also not run locally. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CLM-02 --file docs/product-spec/work-items/FEAT-CLM-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/claim-evidence/claim-evidence.unit.spec.ts src/claim-evidence/claim-evidence-scope.unit.spec.ts src/claim-evidence/claim-evidence.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

| Round | Head | Verdict | Notes |
|---|---|---|---|
| 1 | `0332d847` | CHANGES_REQUIRED | Six P1. (1) Tenant-wide search bypassed the claim's own warehouse: records now use `recordVisible` (tenant-wide ignored). (2) A hidden discrepancy supplied a statement row: the discrepancy's branch and warehouse must be granted. (3) Hidden rows filled the 21-row limit: scope moved into the upload and statement queries (`recordScopeWhere`, D5). (4) An upload matched two returns when a tracking code equals another return's id: the code counts only when no other return holds it as code or id. (5) Session, user and claim-shipment reads were not pinned: `readShopActor` and `shipment: { merchant_id }` (D7). (6) The OpenAPI success envelope and its `meta` were open: `additionalProperties: false`. |
| 2 | `95e44517` | PASS | Merge preservation. |
| 3 | `16c3bf97` | CHANGES_REQUIRED | One P1: the return id matched case-insensitively, so an upload stored for return A under a tracking code equal to `upper(B.id)` was attributed to B. Fix: the id matches exactly and only when no other return of the shop holds it as its tracking code; an ambiguous reference counts for neither (D3). Same-class sweep: events, statement rows and the discrepancy are matched by foreign key, not by a free-text reference; only uploads were affected. |
| 4 | `9807b67f` | CHANGES_REQUIRED (Codex mq2) | P1: the code-vs-id clash lowercased a UUID-shaped tracking code, so return A with code `BBBB…` lost its own upload because return B has id `bbbb…`. Fix: a code clashes with an id only when it equals it exactly (lowercase UUID; the uuid column compares case-insensitively, so the case test is explicit). Unit case added; bun harness RED 11/12 → GREEN 12/12. |
| 5 | pending | pending | |
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Without an approved policy in force for the claim's carrier, category and creation day the verdict is `UNKNOWN` (A2); the verdict counts only evidence the reader may see (D10). Slice B shows the checklist read-only; its unit evidence runs without a browser. Uploads still awaiting antivirus clearance are listed as available evidence; clearance matters when the package is built (A3). The HTTP + PostgreSQL suite was not executed locally.
