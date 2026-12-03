# FEAT-SET-01 — Record a sourced settlement policy per carrier account

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SET-01` |
| Feature ID | `FEAT-SET-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 86, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`) and carrier accounts (`FEAT-CAR-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong batch schedule or transfer lag later flags paid COD as missing or hides a missing transfer; a leaked policy exposes negotiated contract terms of another shop. |
| Allowed paths | `apps/api/src/settlement-policies/**`, one import and one module line in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`, one reader registration in `apps/api/src/body-parsers.ts`, the exported `isSessionExpired` helper in `apps/api/src/session/session.service.ts` (no behaviour change), `prisma/schema.prisma` (one model and one CarrierAccount relation line), `prisma/migrations/20261203140200_feat_set_01_settlement_policies/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-set-01-a1` |
| Implementation checkout | `.worktrees/set01-a1`, rebased on main `6ccd8ad0` for review round 2. |
| Pull Request | Pending. Proposed title `[FEAT-SET-01] Record versioned settlement policies per carrier account`. |

## Business outcome

A shop's finance team can record, for each connected carrier account, when delivered COD becomes eligible for settlement, on which weekdays and at what time the carrier closes a batch, which days are holidays and how many business days the carrier takes to transfer. Each change is a new numbered version with its contract source, so the later missing-statement check can name the exact policy version behind each predicted milestone. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RATE-01 Rate and policy](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SET-01: eligibility, batch schedule, holidays and transfer lag. FEAT-SET-02 owns threshold and carry-forward. |
| [Glossary](../docs/00-control/GLOSSARY.md) | Settlement policy = eligibility, batch, threshold and COD transfer rules. |
| [Business rules, missing statement classification](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Milestones A (eligibility), B (next batch close) and C (carrier transfer) are predicted from the settlement policy; an incalculable milestone is DATA_INCOMPLETE. |
| [PR-05 Audit a settlement](../docs/02-business/END-TO-END-PROCESSES.md) | Step 6: select effective rate/settlement rules. Delivered shipments enter settlement eligibility. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Author rate/policy; approve rate/settlement/claim policy by a reviewer different from the author (DEC-013). |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | `SettlementPolicyVersion`; one carrier account settles zero or more settlement policy versions. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/policies` resource group, session-derived tenant, page pagination, canonical errors. |

## Preconditions and dependencies

No settlement policy storage exists on main. The legacy inventory notes a hardcoded 3-day COD payout SLA in the old prototype; it is not on this API path and is not reused. Concurrent writers own claim policy (FEAT-CLP-01) and rate contracts (FEAT-RATE-01) in their own modules; this item follows the same patterns but adds its own module and table and imports none of their unmerged code.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is draft authoring only.** A1 creates, lists and reads DRAFT versions. Review/approval by a different user, effective-version selection and milestone prediction are later slices. A draft never feeds milestone A–C, so no missing-COD classification can rest on an unapproved policy.
2. **D2 — Per carrier account, version under an account lock.** The ERD hangs the policy on a carrier account, and settlement terms differ between accounts of the same carrier. Versions are numbered per shop and carrier account from 1. The create first reads the carrier account inside the session `merchant_id` and the caller's grants with a plain read, so an id outside them is denied without taking or waiting on a lock; only then is the account row locked (`FOR NO KEY UPDATE`), which serialises numbering and is narrower than a shop-row lock. Under RepeatableRead a row changed since the grant read fails the lock with a serialization error (503), so the grant decision holds for the locked row. The create runs in the D5 RepeatableRead snapshot, so a create that waited on the lock can still see an old version number; the unique index catches it, the create is retried once in a fresh snapshot, and only a second collision returns 409 CONFLICT (retryable). A composite foreign key `(merchant_id, carrier_account_id)` keeps the row inside the account's tenant at database level.
3. **D3 — Policy shape.** Eligibility is whole calendar days after delivery (0–90). The batch schedule is a set of ISO weekdays (1 = Monday, 1–7 entries) plus one cutoff time `HH:MM` in Asia/Ho_Chi_Minh. Transfer lag is whole business days after batch close (0–30). Holidays are up to 60 distinct dates stored on the version. Weekday and holiday lists are stored sorted; duplicates are rejected, not merged. A business day is Monday–Friday and not a listed holiday; a listed holiday also closes no batch. That rule is recorded now and applied by the milestone slice.
4. **D4 — Threshold and carry-forward stay out.** Minimum remittance threshold and opening carry (`opening_carry_vnd`) belong to FEAT-SET-02 (register row 87), so A1 stores no money values.
5. **D5 — Permissions and carrier-account scope.** Reading uses `reconciliation:view_contract_rates`; creating a draft uses `reconciliation:author_rate_policy`. No new permission and no role change. Platform sessions without a shop are denied. Changed in review round 2: the RBAC matrix evaluates permissions within tenant, branch, warehouse and carrier-account scope, so a policy is visible and writable only for carrier accounts inside the caller's grants. The grant filter is the merged FEAT-CAR-02 `accountScope`: an owner without a custom role sees every account; everyone else sees accounts in `carrier_account_scopes` (or `*`) and within `warehouse_scopes`/`store_scopes`. Permission, tenant and grants are read in one RepeatableRead transaction; the guard check is only a first filter. The create uses `RbacService.lockAndAuthorizeActor` (actor, role and role permissions locked) and reads the scopes from the same locked user row. List and get are read-only and take no row locks (round 2): they read the session, user, permissions (`getActorPermissions`) and grants with ordinary reads in the same snapshot, and a session that ended after the guard is 401 SESSION_INVALID with `next_action: LOGIN`. The session check reuses SessionService's rules through its exported `isSessionExpired` (status ACTIVE, absolute lifetime and inactivity limit), so no limit is copied. A serialization failure is a retryable 503.
6. **D6 — Foreign account.** A carrier account id that is unknown, belongs to another shop or lies outside the caller's grants gives the same 400 `VALIDATION_ERROR` on `carrier_account_id` with code `NOT_FOUND`, so account ids of other shops cannot be probed. A malformed, unknown, foreign or out-of-grant policy id on `GET /{id}` returns the same 404.
7. **D7 — Masked audit.** Each create writes an `AuditLog` row in the same transaction with the structured fields, holiday count and correlation ID, passed through `redactSensitiveData`. The free-text `source_reference` is excluded because it can contain contract or contact details.
8. **D8 — Errors.** The module has its own catch-all filter. A payload passes through only when its `error` is an object with string `code`, string `message`, boolean `retryable`, an absent or string `next_action` and absent or well-formed `fields` (an array whose entries are rebuilt from `field`, `code` and `message` only); the passed error is rebuilt from those keys, and a 401 SESSION_INVALID without an action (as `lockAndAuthorizeActor` raises it on the create path) gets `next_action: LOGIN`, which the contract requires; any other HTTP error is rebuilt by status (4xx keeps a generic code, 5xx becomes 503 SERVICE_UNAVAILABLE, retryable), and any non-HTTP error becomes 500 INTERNAL_ERROR without detail. Production runs Nest with `logger: false`, so the filter writes one `formatStructuredLog` line to `console.error` with the correlation ID and only the constructor name. A route-scoped body reader, registered in `applyBodyParsers` before the global JSON parser, answers malformed JSON or invalid UTF-8 with 400, a body over 32 KiB with 413, another media type, charset or content encoding with 415, and a body sent to a read route with 400, all before authentication. Every error carries `meta.correlation_id` and `Cache-Control: private, no-store`; success and error bodies are written with `res.end` and the same header, so no ETag or 304 is produced. 503 (RBAC seed not ready or serialization failure) is declared on all three operations.
9. **D9 — No Idempotency-Key.** Creating a draft has no external effect; a retried POST creates another visible draft version. The API convention requires the key only for external-effect commands.

## Author boundary and scope

In scope: the table and migration, `POST /api/v1/policies/settlement`, `GET /api/v1/policies/settlement` (filter `carrier_account_id`, page/page_size) and `GET /api/v1/policies/settlement/{id}`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: editing or deleting a draft, approval and activation, overlap checks between approved ranges, milestone prediction and missing-statement classification, threshold and carry-forward (FEAT-SET-02), the SCR-RATE-01 settlement tab, and any carrier call.

## Business rules and edge cases

- The tenant comes only from the session. A body carrying `merchant_id` or any unknown key is rejected with 400 and nothing is written.
- Validation errors name the field and never echo submitted values.
- Impossible dates (2026-02-30), `effective_to` before `effective_from`, times such as `24:00`, weekdays outside 1–7, empty or duplicate weekday lists and duplicate holidays are rejected.
- `source_reference` is required; the submitted value is at most 512 Unicode code points (as the contract and the VARCHAR column count) and free of control characters, and only then is it trimmed, which must leave a non-empty value.
- Every body key, including an empty one, is checked against the allowlist, and only own properties are read.
- Listing is bounded (page 1–100000, page_size default 50, max 200, both declared inline in the contract and echoed in `meta`) and ordered by carrier account, newest version first.

## API, event and data impact

New table `settlement_policy_versions` (additive migration; unique `(merchant_id, carrier_account_id, version)` which also serves the list order; composite FK to `carrier_accounts(merchant_id, id)` with cascade; CHECK constraints mirror D3: both lists NOT NULL, one-dimensional, free of NULL elements and duplicates through the IMMUTABLE `settlement_policy_list_is_set` function, weekdays within the explicit list 1–7, a non-blank source). New operations `createSettlementPolicy`, `listSettlementPolicies`, `getSettlementPolicy` and schemas `SettlementPolicy*` in OpenAPI; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/settlement-policies/settlement-policies.controller.ts:34` — routes, guards, permission per route and session tenant.
- `apps/api/src/settlement-policies/settlement-policies.service.ts:52` — RepeatableRead snapshot per request; versioned create under the account lock with masked audit; grant-scoped list and get.
- `apps/api/src/settlement-policies/settlement-policy-input.ts:73` — strict body and query validation.
- `apps/api/src/settlement-policies/settlement-policy-scope.ts:62` — permission, tenant and carrier-account grants in one snapshot: locking writer, non-locking reader (D5).
- `apps/api/src/settlement-policies/settlement-policy-body-parser.ts:80` — route-scoped body reader (D8), registered in `apps/api/src/body-parsers.ts`.
- `apps/api/src/settlement-policies/settlement-policies.filter.ts:76` — catch-all canonical error envelope.
- `prisma/migrations/20261203140200_feat_set_01_settlement_policies/migration.sql:1` — table, unique index, composite FK, CHECK constraints.
- `docs/product-spec/contracts/openapi.yaml` — `/policies/settlement` paths and `SettlementPolicy*` schemas.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SET-01-01 | A1. An author creates two policies for the same carrier account. | 201 with DRAFT versions 1 then 2, sorted weekdays and holidays, request correlation. One audit row per create without source text. | integration, HTTP + PostgreSQL |
| AC-SET-01-02 | A1. A body has an unknown key, bad range, bad time, empty or duplicate list, blank source, bad dates, or another shop's account. | 400 VALIDATION_ERROR naming the field without echoing values; foreign and unknown accounts look the same; no row is written. | unit table + integration |
| AC-SET-01-03 | A1. Requests without a session, a create without the author grant, and reads without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data. A reader with the view grant gets 200. | integration, HTTP |
| AC-SET-01-04 | A1. Another shop's owner reads a policy id of this shop, lists, and creates on its own account. | Foreign, unknown and malformed ids give the same 404; its list holds no rows of this shop; its versions start at 1 and stay invisible to this shop. | integration, HTTP + PostgreSQL |
| AC-SET-01-05 | A1. Filtered and paged list, a reader granted one carrier account, invalid page size or filter, then detail read. | Rows filtered by carrier account and by the reader's grants, newest version first; an out-of-grant id is 404; paging honoured; invalid values give 400; detail returns the stored version. | integration, HTTP + PostgreSQL |
| AC-SET-01-06 | A1. A handler fails with a non-HTTP error such as a database error. | 500 INTERNAL_ERROR with meta.correlation_id and no message, stack or driver detail. | unit, exception filter |

## UI states

No UI in A1. The SCR-RATE-01 settlement policy tab (list per account, create draft, version history with source, author and status) is a later slice and consumes these operations.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Draft versions (this branch) | Table, create/list/get API, contract, AC-01…06. About 410 lines in the module. |
| A2 — Review and activation | Submit, approve by a different user with `reconciliation:approve_rate_policy` (DEC-013), reject; non-overlapping approved effective ranges per account; masked audit per transition. |
| A3 — Milestones | Resolve the effective approved version for an account and date; predict milestones A, B and C with the D3 business-day rule; DATA_INCOMPLETE when no version applies. |
| B — Screen | SCR-RATE-01 settlement policy tab with version history. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id` and the caller's carrier-account grants; the client cannot supply a tenant; the carrier account is checked inside the tenant and grants.
- [x] Session, RBAC and permission guards on every route; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured and masked; free text is excluded.
- [x] No money values, external calls or hardcoded carrier terms.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-policies/settlement-policies.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SET-01-02 | `apps/api/src/settlement-policies/settlement-policies.unit.spec.ts:33` | RED with the unknown-key check removed: `actual: undefined, expected: 'merchant_id'`. GREEN: pass. |
| AC-SET-01-06 | `apps/api/src/settlement-policies/settlement-policies.unit.spec.ts:87` | RED with the error text placed in the 500 message: marker found in the body. GREEN: pass. |
| AC-SET-01-01…05 | `apps/api/src/settlement-policies/settlement-policies.supertest.spec.ts` | Written, not run locally (no database by rule). Run: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-policies/settlement-policies.supertest.spec.ts` with an injected DATABASE_URL in the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SET-01 --file docs/product-spec/work-items/FEAT-SET-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/settlement-policies/settlement-policies.unit.spec.ts src/settlement-policies/settlement-policies.supertest.spec.ts
pnpm db:migrate:status
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Review round log

| Round | Head | Verdict | Repair |
|---|---|---|---|
| 1 | `39c8f025` | Codex FAIL, 10 findings | Carrier-account grants (D5 changed); permission, tenant and grants in one RepeatableRead snapshot via `lockAndAuthorizeActor`; supertest DB fallback only on `GITHUB_ACTIONS=true`; filter passes only well-formed payloads and logs the constructor name; route-scoped body reader with 400/413/415; 503 declared; empty-key allowlist with `Object.hasOwn`; NOT NULL, set and explicit-list CHECKs; inline page maximum and list `meta` page/page_size; code-point length. Rebased on main `6ccd8ad0`. |
| 2 | `72c76a16` | Codex FAIL, 4 findings | Structured `console.error` log in the filter (Nest logger is off in production); grant read before the account lock; `fields` validated and rebuilt; source length checked before trimming. Also: read-only list and get no longer take `lockAndAuthorizeActor` row locks; error bodies via `res.end`; supertest viewer fixture uses `ACCOUNTANT` (a `RoleEnum` value). Merged main `10c316ce`. |
| 3 | `0dcc6890` | Codex FAIL, 2 findings | The reader's session check applies SessionService's inactivity limit through the exported `isSessionExpired`; the filter adds `next_action: LOGIN` to a 401 SESSION_INVALID that lacks it. |

## Residual limitations

Drafts cannot be edited, approved or used yet (A2/A3). The HTTP + PostgreSQL suite and the migration were not executed locally. Holidays are entered per version, not shared as a national calendar; a shared calendar can be added when a second consumer needs it. Policy values are shop-entered and sourced; Ship Dễ does not verify them against the carrier.
