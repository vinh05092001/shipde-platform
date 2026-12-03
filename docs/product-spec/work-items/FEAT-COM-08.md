# FEAT-COM-08 — Recover unsent form input after a session expires

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-COM-08` |
| Feature ID | `FEAT-COM-08` |
| Status | `IN_PROGRESS` |
| Delivery order | 27, S01, Shared platform |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 also uses merged `FEAT-AUTH-06` sessions, `FEAT-RBAC-01` grants and the `FEAT-SUP-01` support request capability. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. Drafts hold free text that can include recipient addresses or phone numbers. A leak across users or shops, or an overwrite from another tab, loses or exposes input. |
| Allowed paths | `apps/api/src/drafts/**`, `apps/api/src/support/support.create.dto.ts`, `support.create.service.ts`, `support.create.unit.spec.ts` and `support.module.ts` (B review round 7, D8: the create discards its draft), `packages/config/src/drafts.ts` and `packages/config/src/index.ts` (A2 lifetime setting), `.env.example` (A2), `apps/api/src/app.module.ts`, `apps/api/src/main.ts` (draft body parser registration), `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261202160000_feat_com_08_form_drafts/**`, `prisma/migrations/20261205123700_feat_com_08_draft_tombstone/**` and `apps/api/test-manifest/210-drafts.txt` (B review round 4, D8 server tombstone), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, `apps/web/src/features/support/**` and `apps/web/e2e/support-*` (B), `apps/web/playwright.interactions.config.ts`, `apps/web/src/tests/support-draft-*` and `apps/web/package.json` (B unit tests), this Work Item, its register row and its traceability row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-com-08-b` |
| Pull Request | A1 #716 and A2 #736 merged. B pending, proposed title `[FEAT-COM-08] Slice B: autosave the support request and offer it back after signing in again`. |

## Business outcome

A shop user who is typing into a form when the session times out or expires does not lose that input. After signing in again, the same user in the same shop gets the last saved input back and can continue or discard it. Nobody else can read it, and it disappears after a bounded time. [Shared platform catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#2-shared-platform) · [Shared screen contract](../docs/03-ux/SCREEN-SPECIFICATIONS.md#shared-screen-contract)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#2-shared-platform) | FEAT-COM-08: preserve user input after timeout/session expiry. |
| [Shared screen contract](../docs/03-ux/SCREEN-SPECIFICATIONS.md#shared-screen-contract) and [global interaction capabilities](../docs/03-ux/INFORMATION-ARCHITECTURE.md#global-interaction-capabilities) | Every form has a dirty-form warning and draft recovery. Drafts are kept across recoverable failures. |
| [Frontend state rules](../docs/06-architecture/FRONTEND-ARCHITECTURE.md#state-rules) | Draft form state is local or persisted explicitly. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md#api-conventions), [error envelope](../docs/05-api-integrations/INTERNAL-API.md#error-envelope) and [error classes](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#canonical-error-classes) | Session-derived tenant, canonical errors with `meta.correlation_id`, `CONFLICT` for a version mismatch. |
| [Data classification](../docs/04-data/DATA-DICTIONARY.md#data-classification), [privacy](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md#privacy) and [retention](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md#retention) | Recipient contact and address are Restricted. Collect only what is needed. Retention is configured and deletion is audited. |
| [RBAC enforcement](../docs/02-business/RBAC-APPROVAL-MATRIX.md#enforcement) | Server-side capability checks on every request. |

## Preconditions and dependencies

Sessions expire server-side (`device_sessions.expires_at`, enforced by `SessionGuard`). `RbacService` resolves live grants. `support:request_create` exists and is granted to OWNER and OPS_CSKH. No source names a draft entity, a draft TTL or the first form, so D1 to D4 below settle them.

## Decisions and clarification markers

Decided by Claude on 2026-12-02 under the Operator's standing authorization. The Operator may override; a change revises the matrix before the next slice.

1. **D1 — Server-side drafts.** Browser-only storage cannot survive a different device, cleared storage or a shared terminal where the next user must not see the input. A1 stores the draft server-side, keyed by shop, user and form. The B slice may also keep a local copy for offline typing, but recovery after sign-in reads the server.
2. **D2 — Closed form registry.** A draft is accepted only for a listed form, with that form's field names and lengths, and only from a user holding the capability that submits the form. Unknown forms and fields are rejected, not dropped. This keeps arbitrary JSON and secrets out of storage. A1 lists one form, `support_request` (`support:request_create`), because its free-text description is the costliest input to retype. Other forms are added per slice.
3. **D3 — Lifetime.** A draft lives `FORM_DRAFT_TTL_DAYS` days from its latest save (default 7, an integer from 1 to 90; any other set value fails startup validation), then reads as absent. A1 used a code constant; A2 moved it to validated configuration in `@shipde/config`. A changed setting applies to later saves, not to drafts already saved. The owner's user or shop deletion cascades.
4. **D4 — Version check.** Each save must send the version it last read, or `null` for a new draft; omitting it is a 400. A mismatch is `409 CONFLICT` with `current_version`, so a second tab cannot silently overwrite the first. The save locks the actor row through `RbacService.lockAndAuthorizeActor`, which serializes one user's saves. Versions never repeat for a user and form: discard clears the fields and ends the draft at the epoch (not at the instance's clock, so an instance whose clock runs behind still treats it as ended) but keeps its row as a tombstone, and a new draft after discard or expiry continues from the last version. A save based on any earlier read therefore conflicts. Rejected alternative: deleting the row and restarting at 1, which let a stale tab overwrite a replacement draft. The A2 purge must keep this property (clear expired fields, keep the version). Review round 4 of B adds a hold after a discard (D8).
5. **D5 — Audit.** Autosave can fire every few seconds, so each save is not audited. Starting a draft and discarding it are audited with form key, version (the started or discarded one) and correlation ID only. Field values never enter the audit log, errors or logs.
6. **D6 — Error envelope.** Draft routes read every request body with their own parser, registered before the global JSON and urlencoded parsers, so a `null` body reaches validation as 400 `VALIDATION_ERROR` on `body`. Like the global parser it decodes `gzip`, `deflate` and `br` and applies the 64 KiB limit to the decoded body. Only `application/json` with at most a `charset=utf-8` parameter counts as JSON. An empty save body, another media type, an unknown or corrupt encoding (even with an empty body), unparsable input or invalid UTF-8 (never replaced with U+FFFD), or a read or discard that carries a body or a non-identity `Content-Encoding` gets 400 and an over-64 KiB decoded body 413, all in the canonical envelope (no 415 code exists in the catalogue). `Content-Length` is checked early against 64 KiB only for identity encoding; compressed input is capped at 128 KiB on the wire. The controller filter turns any non-HTTP failure into 500 `INTERNAL_ERROR` without detail. Every error carries `meta.correlation_id`.
7. **D7 — Purge (A2).** Every API instance runs the purge every 10 minutes. It clears the fields of drafts whose lifetime has ended and ends them at the epoch, keeping row and version (D4), rather than deleting rows. Rows are claimed with `FOR UPDATE SKIP LOCKED` and the update re-checks the claim, so concurrent runs clear disjoint rows, never block each other and never clear a row twice or one re-saved meanwhile. A run handles at most 10 batches of 500 rows in one transaction with its audit row, so the recorded counts always match the committed purge; a larger backlog drains over later runs. Each run that clears at least one draft writes one platform audit row `FORM_DRAFTS_PURGED` (`merchant_id` null, actor `SYSTEM`) with the fixed reason `Draft lifetime elapsed` and run ID, cleared count, batches and batch size only: no shop, user, form values or draft keys. A run that clears nothing writes no row, so idle instances do not flood the audit log (the retention rule audits deletion). Rejected alternatives: deleting rows (breaks D4 version continuity) and `@nestjs/schedule` (new dependency; the repo runs maintenance with unref'd intervals, as `ExportMaintenance` does).
8. **D8 — Web copy, owner binding and the draft of a created ticket (B).** The typed text and its draft version live in module memory only (`draft-store.ts`), never in browser storage, so a shared terminal keeps nothing after a reload and the AppShell remount on sign-out keeps the text. The text belongs to the shop and user who typed it (`merchant:user`): after a 401, a sign-in by the same user in the same shop sends it with the version it was based on; another user or shop finds an empty form and the text is dropped unsent. The form renders only a snapshot whose `merchant:user` is the signed-in one, checked during render (`ownedDraft`), because the store takes a new owner only in an effect after the commit. Every draft request and answer is bound to the session's token and shop and checked against the stored session before it is sent and when it returns; a 401 signs out only if the token that got it is still the stored one. Draft requests run one at a time and a PUT is never aborted (aborting stops only the browser's wait, not the server).
   **Chosen design (review round 7): the create discards the draft on the server, in the transaction that creates the ticket.** `POST /support/requests` carries `draft_version` (the version the form's text is based on, null when it knows no live draft) and `draft_writer` (a UUID per form instance, `draft-store.ts`, also sent as `writer` with every PUT and stored on the row in the nullable `form_drafts.writer` column). After the ticket, its audit row and its replay row, the same transaction (actor row locked, so serialized with this user's saves and discards) applies one rule. A live draft newer than `draft_version` and not written by `draft_writer` is another tab's or session's work and is kept untouched. Otherwise the draft ends exactly like a DELETE: fields cleared, ended at the epoch, a held tombstone at the next version for the draft lifetime, written even when no live draft exists (so a save in flight from a form that knew no draft is refused too). `draft_version: null` decision: a live draft the form never saw (no version known) is kept unless this form wrote it, because it can only be another tab's or session's work. A body with neither key names no draft and touches none (other API clients). A replay of the same Idempotency-Key returns before this step and discards nothing, so it cannot erase a draft started after the ticket; a failed create (validation, context, audit) rolls the discard back with the ticket. Consequences: a save of this form committed before the create (its answer lost) carries this form's writer and is discarded (P1); a save of this form landing after the create is based on a version before the tombstone and gets `409 DRAFT_DISCARDED`, so it never reappears (P1); tab B's draft, started from the tombstone or saved on top of the known version, is newer and from another writer, so it is kept even with identical text (P0). The client sends nothing after a 2xx: `draftSubmitted` clears the local text, drops answers still in flight (generation bump) and takes a new writer id for the next form. The recovery prompt's explicit discard keeps the versioned DELETE (round 6). The writer id is not a secret: drafts are keyed by the session's shop and user, so a guessed id can only discard the caller's own draft.
   **Review round 8.** The create is a draft request too: `sendCreate` (`useSupportCreate.ts`) sends the POST only while the captured token and shop are still the stored session (`isStoredSession`, the same check every GET, PUT and DELETE passes), otherwise nothing is sent; its 401 signs out only while the token that got it is still stored (`isStoredToken`, shared with the draft queue). A `DRAFT_DISCARDED` answer to a save of exactly the text sent in a create that may have committed is terminal for that text: the store clears it and keeps the tombstone's version for new text, instead of re-saving it at that version. The marker (`creating`, the text at send time) lives in the draft store, not in form state, so a form left and reopened after a lost create answer still knows; it is dropped when the create is proven not created (400/409, or a 401 or 403 with no earlier uncertain send), on a 2xx and with the identity. A tombstone for text never sent in a create still continues the draft as before.
   History of the post-create discard, rounds 1-6, all client cleanup and all superseded by round 7. Round 1: a refused post-create DELETE was retried before the next read. Round 2: the DELETE waited for the in-flight PUT's answer (aborting the PUT let it commit after the DELETE). Round 3: a lost PUT could still commit after the DELETE; a client fingerprint guard of the ticket's text was added. Round 4: the guard's cleanup DELETE could erase another tab's newer draft and a fresh tab had no memory of it, so the guard was removed and the server got the held tombstone (`discarded_until`, migration `20261205123700_feat_com_08_draft_tombstone`): while held, a save whose `version` is not the tombstone's gets `409 DRAFT_DISCARDED` (`current_version: null`, `discarded_version`), a new draft starts only from `discarded_version`, and the web resends once from it. Round 5: a confirmed post-create DELETE was not repeated and its answer counted only while its session was stored. Round 6: every DELETE names its version (`?version=N`) and a newer live draft is kept (409 `CONFLICT`); a 409 on the post-create DELETE was settled by a read that compared text, with pending discards kept per `merchant:user` (`draft-pending.ts`). Round 7 review: that content match erased tab B's newer draft with identical text (P0), and a PUT of text A committed before the create, answer lost, was offered back after B was submitted because its text differed (P1).
   Rejected alternatives: every client-side post-create cleanup (rounds 1-6: ordering, a fingerprint guard, retries, a pending-discard map, a content-matching verification), because the client cannot know the outcome of a save whose answer was lost nor tell its own save from another tab's with the same text; `draft_version` alone, without the writer (a save of this form committed before the create is newer than the version the form knew and would be kept, the P1); keeping the draft when no live draft is known (a save in flight with `version: null` would then create it after the ticket); sessionStorage or localStorage copies (a later user of the same browser could read them); `If-Match` for the prompt's DELETE (a query parameter keeps the conditional in the contract's own parameter list and needs no ETag on reads).
9. **D9 — Choices (B).** After sign-in, a saved draft and an empty form show "Khôi phục bản nháp" with the saved time: restore, or discard (DELETE). A 409 reads the newer draft and shows it: use it, or keep the typed text (saved over it with the newer version). While either choice is open, the fields and submit are locked so neither text is overwritten unseen. A 409 with `current_version: null` starts a new draft once. "Đã lưu bản nháp" appears only after a 200 for exactly the text on screen. Autosave waits 1 s after typing stops and flushes on leaving the form or hiding the page; it pauses while a create is pending or uncertain. Review round 1 tightened four rules. Leaving never erases unsent text: a flush during a save in flight sends the latest text right after it, and the text is forgotten only after the server confirms it. The base version moves only on a 200, a strict 409 `null`, a read equal to the text, a confirmed discard or the user's own choice, so an open conflict survives a re-sign-in instead of being saved over. Only a 204 (or a canonical 404) counts as discarded: a refused discard keeps the prompt with an error and can be retried (the draft of a created ticket is discarded by the create itself since round 7, D8). Every error body is decoded strictly against `ErrorResponse` (`code`, `message`, `retryable`, `meta.correlation_id`; a 409 also needs `CONFLICT` and `current_version`); an off-contract answer is an error state and never leads to a write. 401 and 403 still decide on the status alone. Review round 2 tightened three more. A 200 confirms a save only when its returned fields equal the text sent; any other text keeps the local copy, its base version and the unsaved state, shows the save error and is never forgotten. The automatic retry after a 409 is budgeted once per user action (typing, a prompt choice, a sign-in) across the whole chain: a 409 `null`, or a 409 followed by a read that finds no draft, sends the text again once; a second one stops autosave with the save error until the user acts again. A 403 on the recovery prompt's discard (the user may no longer keep drafts) still leaves the prompt actionable: restore takes the saved text into the form and discard closes the prompt without another request, the server draft then ends with its lifetime (D3). The prompt enables exactly the choices the machine accepts (`choices()`), checked by a test over every prompt state and choice.
10. **D10 — Draft state machine (B, review round 1).** `draft-machine.ts` holds every transition as a pure `step(state, event)` that returns the next snapshot and its effects (timer, read, save, discard, forget); `draft-store.ts` only runs those effects and binds them to the session. Each transition has a unit test. Rejected alternative: patching the four paths in the imperative store, which left the same classes of bug possible on the other paths.

## Author boundary and scope

In scope for A2: the `FORM_DRAFT_TTL_DAYS` setting, the scheduled purge with its audit row, a unit spec and a job + PostgreSQL Supertest for AC-11. In scope for A1: `GET`, `PUT` and `DELETE /api/v1/drafts/{form_key}`, the `form_drafts` table, OpenAPI and generated contract types, and tests for AC-01 to AC-08. In scope for B: autosave, the recovery and conflict prompts and the discard after a created ticket on `/support/new`, with stubbed-transport interaction specs for AC-09 and AC-10. Out of scope: further forms, configurable lifetime and purge (A2), drafts for shipment or order commands that have their own `DRAFT` domain state (FEAT-SHP-01), and any submit behaviour.

## Business rules and edge cases

- Identity and shop come from the live session only. A different user, or the same ID under another shop, gets the same 404 as a missing draft.
- Read and discard need the form capability as well as save, so revoked access cannot recover stale input.
- An expired or discarded row (ended at the epoch) is treated as absent for read and version checks. After expiry a new save with `null` continues at the next version (D4). For the draft lifetime after a discard, only a save sending the tombstone's `discarded_version` starts a new draft; any other gets 409 `DRAFT_DISCARDED` (D8).
- Discard names the version it discards (`?version=N`, absent when no live draft is known). A live draft of another version is newer and is kept (409 `CONFLICT`, `current_version`). Otherwise it is 204 whether or not a draft existed, clears the stored fields at once and leaves a held tombstone; repeating a discard that succeeded writes nothing (D8, round 6).
- A created support request discards the caller's draft in its own transaction (`draft_version`, `draft_writer`): a live draft newer than `draft_version` and saved by another writer is kept; otherwise a held tombstone is written as by DELETE. A replayed create discards nothing (D8, round 7).
- An empty field set is a valid draft. Submit rules (minimum lengths, linked records) are not applied to drafts.

## API, event and data impact

`form_drafts (merchant_id, user_id, form_key)` primary key, `fields` JSONB, `version`, `expires_at`, nullable `discarded_until` (B round 4, D8), nullable `writer` UUID (B round 7, D8; the saving form instance, null on tombstones), timestamps, foreign keys cascading from merchant and user, index on `expires_at` for the A2 purge. The response is `{ data: { form_key, version, fields, saved_at, expires_at }, meta: { correlation_id } }`. A save refused by a held tombstone gets 409 with `error.code` `DRAFT_DISCARDED`, `current_version: null` and `discarded_version`. `FormDraftSave` takes an optional `writer` (UUID); `SupportRequestCreate` takes optional `draft_version` (integer >= 1 or null) and `draft_writer` (UUID or null), part of the idempotent request body. No event, worker or outbox.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-COM-08-01 | A1. A user saves a support request draft twice, the session expires, the user signs in again and reads it. | The expired session gets 401. The new session gets the same fields at version 2 with about 7 days left. | integration, HTTP + PostgreSQL |
| AC-COM-08-02 | A1. A save without a token, and a save or discard with a revoked session. | Each gets 401 with `meta.correlation_id`. The stored draft is unchanged. | integration, HTTP + PostgreSQL |
| AC-COM-08-03 | A1. A colleague in the same shop and a user of another shop read the owner's draft, then save or discard their own. | Both reads get 404 without draft text. Their own writes leave the owner's draft unchanged. | integration, HTTP + PostgreSQL |
| AC-COM-08-04 | A1. A user whose role lacks `support:request_create` saves, reads and discards. | Each gets 403 FORBIDDEN_PERMISSION_REQUIRED. No draft row exists. | integration, HTTP + PostgreSQL |
| AC-COM-08-05 | A1. Unknown form, unknown, empty-named or nested field, over-long text, missing or bad version, or a `null`, malformed or non-object body; an over-64 KiB form-encoded body; a gzip-compressed valid save. | 400 VALIDATION_ERROR naming the field, with `meta.correlation_id` over HTTP; the oversized body gets 413 in the same envelope. Valid partial input is accepted, compressed or not. | unit, validation; integration, HTTP |
| AC-COM-08-06 | A1. Two tabs save the same draft from different versions, including after one tab discards and starts a new draft. | Each stale save gets 409 CONFLICT with `current_version`. The new draft takes the next version. Stored fields are the last accepted save. | integration, HTTP + PostgreSQL |
| AC-COM-08-07 | A1. A draft passes its expiry, then is read and saved. | Read gets 404. The old version gets 409. A save with null version starts a new draft at the next version. | integration, HTTP + PostgreSQL |
| AC-COM-08-08 | A1. The user discards a draft twice. | Both get 204, a read gets 404 and the stored fields are empty, ended at the epoch. Audit has one start (version 1) and one discard (version 2) row without field values. | integration, HTTP + PostgreSQL |
| AC-COM-08-09 | B. The session expires while the support form has unsaved text, and the user signs in again. | The form offers to restore the last saved text in Vietnamese, and restore or discard works by keyboard. | e2e, browser + live API |
| AC-COM-08-10 | B. The support request is submitted successfully, or the save gets 409. | Submit discards the draft. A conflict shows the newer draft and lets the user choose. | integration, component states |
| AC-COM-08-11 | A2. Configured lifetime elapses for many drafts. | A purge clears only expired drafts, keeps their version and records the outcome. | unit, config and batching; integration, job + PostgreSQL |

## UI states

B only. Autosave after typing pauses and before navigation. On 401 keep the local copy and send it after sign-in. Show "Khôi phục bản nháp" with saved time, restore and discard. Show a conflict prompt on 409. Never claim the draft is saved before a 200.

## Slice plan and task breakdown

| Slice | Deliverable and evidence |
|---|---|
| A1 — merged #716 | Draft API for `support_request`, table, contract and AC-01 to AC-08. About 410 hand-written production lines including OpenAPI and schema. |
| B — this branch | Autosave and recovery on the support request form. AC-09 and AC-10 with browser evidence (stubbed transport). About 430 production lines, plus the round-4 server tombstone hold (D8: service, column, OpenAPI). |
| A2 — merged #736 | Configured lifetime, scheduled purge with an audited outcome, AC-11. About 175 production lines. |
| Later forms | Each further form adds a registry entry with its capability and field limits, plus its own AC rows. |

- [x] T01 — Record D1 to D5 and the matrix.
- [x] T02 — Write the A1 unit and Supertest specs.
- [x] T03 — Implement A1 and run the unit spec, typecheck and lint.
- [ ] T04 — Run the Supertests against an isolated database in the controller gate.
- [x] T05 — A2: move the lifetime to configuration, add the purge, write the AC-11 unit spec and Supertest.
- [ ] T06 — A2: run the purge Supertest in the controller gate.
- [x] T07 — B: autosave, recovery and conflict prompts, discard on create; AC-09 and AC-10 interaction specs.

## Constitution check

- [x] Every read and write is keyed by the session's shop and user server-side.
- [x] Draft text stays out of audit rows, errors and logs.
- [x] No money, carrier or external side effect.
- [ ] Supertest GREEN recorded by the isolated gate.

## WHERE (key files)

- `apps/api/src/drafts/drafts.forms.ts:10` — form registry. `:39` closed save validation.
- `packages/config/src/drafts.ts` — `FORM_DRAFT_TTL_DAYS` validation and `resolveFormDraftTtlMs`.
- `apps/api/src/drafts/drafts-purge.ts` — scheduled purge, `SKIP LOCKED` claim, count-only audit row.
- `apps/api/src/drafts/drafts.service.ts:67` — capability check under the actor lock. `:93` versioned save with continuing versions and the held-tombstone check (`DRAFT_DISCARDED`). `:149` epoch tombstone discard with a new version and `discarded_until`. `:171` value-free audit.
- `apps/api/src/drafts/drafts.controller.ts:30` — guarded routes. `drafts-exception.filter.ts` — catch-all canonical filter. `drafts-body-parser.ts` — draft body reader (any content type, decoded) registered in `apps/api/src/main.ts`.
- `prisma/schema.prisma:351` and `prisma/migrations/20261202160000_feat_com_08_form_drafts/migration.sql` — table. `prisma/migrations/20261205123700_feat_com_08_draft_tombstone/migration.sql` — `discarded_until` (D8).
- `docs/product-spec/contracts/openapi.yaml:111` — paths and schemas.
- `apps/web/src/features/support/draft-machine.ts` — B: the draft state machine (D10). `draft-store.ts` — memory-only text, owner binding, serial request queue, 401 sign-out; runs the machine's effects. `draft-api.ts` — closed-schema decoding, including `DRAFT_DISCARDED`. `DraftPrompt.tsx` — recovery and conflict choices, saved-state line. `useSupportDraft.ts` — attach, pause and flush. `NewSupportRequest.tsx` — clears the local text after a created ticket (no request). `SupportRequestForm.tsx` — puts `draftClaim` in the create command.
- `apps/api/src/drafts/drafts.service.ts` `discardSubmitted` and `apps/api/src/support/support.create.service.ts` — the create's draft discard in the creating transaction (D8, round 7); `support.create.dto.ts` `draftClaim` — strict `draft_version` / `draft_writer`.

## Verify & RED

AC-COM-08-05. RED: with unknown fields skipped instead of rejected, the spec failed with `Missing expected exception`. GREEN: 1 pass, 0 fail. Review round 1 added the empty-named key and missing `version` cases, which failed the same way before `draftSave` rejected them.

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts.forms.unit.spec.ts
```

The Supertests (AC-01 to 04 and 06 to 08) need an injected test `DATABASE_URL` with this migration applied. The writer type-checked them but did not run them.

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts.supertest.spec.ts
```

A2, AC-COM-08-11. RED: with the audit written for runs that clear nothing (`cleared >= 0`), the unit spec failed with `AssertionError: Expected values to be strictly equal` (1 pass, 1 fail). GREEN: 2 pass, 0 fail. The purge Supertest was type-checked but not run by the writer.

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts-purge.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts-purge.supertest.spec.ts
```

B, AC-COM-08-09 and AC-COM-08-10 (stubbed transport, 6 tests; the existing support-request spec still passes, 15 passed in total). RED: with the discard bound to the store's session instead of the creating owner, the submit test failed (`Expected: "DELETE"`, `Received: "GET"`), because the form's leave ran first. With the identity reset removed, the other-user test failed (`Expected: ""`, `Received: "Không in được nhãn GHN"`). GREEN after each fix. The live-API browser run named in AC-09 is not part of this slice's local evidence.

```sh
pnpm --filter @shipde/web exec playwright test -c playwright.interactions.config.ts support-draft support-request --workers=1
```

Review round 1 (D9, D10). RED on head `547742c7`: the four repros in `support-draft-store.test.ts` failed for the reported causes. Leaving during a save sent no newer text (`actual PUT version null`, expected the follow-up PUT with version 1). The conflict prompt moved the base version (`actual 2`, `expected 1`). A refused discard closed the prompt (`actual undefined`, `expected 'recover'`). The post-create discard was not retried (`actual 'GET'`, `expected 'DELETE'`). A malformed 409 triggered a second PUT (`actual 2`, `expected 1`). GREEN: 27 pass, 0 fail (21 transition tests in `support-draft-machine.test.ts`, 6 in `support-draft-store.test.ts`). The interaction suites pass with 16 passed, 0 failed and 0 skipped. That count includes a new refused-discard test. The FEAT-SUP-01 leave test now waits for the flushed save before checking that the text is forgotten.

```sh
pnpm --filter @shipde/web exec tsx --test src/tests/support-draft-machine.test.ts src/tests/support-draft-store.test.ts
```

Review round 2 (D8, D9). RED on head `11cb13b2`: the four repros in `support-draft-round2.test.ts` failed for the reported causes. With a transport that rejects on abort like `fetch`, the post-create DELETE went out while the PUT was unanswered (`actual [GET, PUT, DELETE]`, `expected [GET, PUT]`). After a 403 on the prompt's discard, restore left the prompt open (`actual { kind: 'recover' }`, `expected null`). 409 `null`, 409 `null`, then a 404 read led to a third PUT (`actual 1`, `expected 0`). A 200 with other text erased the left form's text (`actual ''`, `expected 'Không in được nhãn'`). GREEN: 32 pass, 0 fail (5 in `support-draft-round2.test.ts`, including the prompt-state by choice table, 21 machine, 6 store). The round-1 machine test for a second 409 `null` now expects a stop, not a read.

```sh
pnpm --filter @shipde/web exec tsx --test src/tests/support-draft-round2.test.ts
```

Review round 3 (D8). RED on head `23629112` (with only the new test seam stubbed): the exact interleaving in `support-draft-round3.test.ts` (first PUT `version: null` fails on the wire, ticket created, DELETE 204, the late PUT recreates the draft, the form is reopened) read the recreated draft and offered it without deleting it (`actual 'GET'`, `expected 'DELETE'`), and no follow-up read ran after the lost PUT (`actual []`, `expected ['GET']`). GREEN: 6 pass, 0 fail in `support-draft-round3.test.ts` (the repro, the bounded follow-up, its cancellation and skip without a lost PUT, another user, different text, the window expiry, the sessionStorage restore and off-shape storage); round 2 5, store 6 and machine 21 still pass.

```sh
pnpm --filter @shipde/web exec tsx --test src/tests/support-draft-round3.test.ts
```

Review round 4 (D8). The round-3 guard and `support-draft-round3.test.ts` are removed with it. API RED on head `03ab9f42`: `drafts-tombstone.unit.spec.ts` failed 4 of 4 for the reported cause. A `version: null` save after a DELETE with no draft was applied (`expected a 409`), as was one after a discarded draft. A save with an earlier version got `CONFLICT` instead of `DRAFT_DISCARDED`. No hold was kept (`held for FORM_DRAFT_TTL_DAYS`, actual false). GREEN: 4 pass, 0 fail (forms and purge unit specs still pass, 7 in total). The new `drafts-tombstone.supertest.spec.ts` and the updated AC-06 case in `drafts.supertest.spec.ts` are type-checked; CI runs them against PostgreSQL. Web RED on head `03ab9f42` (only the test file new): `support-draft-round4.test.ts` failed 5 of 5. `DRAFT_DISCARDED` decoded as `failed` (`expected { kind: 'tombstone', version: 3 }`), so a fresh tab never started a new draft (`actual version null`, `expected 2`). The guard deleted a draft another tab saved after the ticket (`actual 2` DELETEs, `expected 1`). A read answered after another tab's sign-in still sent the guard's DELETE (`nothing sent after the read`). GREEN: 5 pass, 0 fail; machine 21 (the 409 test now also covers `DRAFT_DISCARDED`), round 2 5 and store 6 still pass.

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts-tombstone.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts-tombstone.supertest.spec.ts
pnpm --filter @shipde/web exec tsx --test src/tests/support-draft-round4.test.ts
```

Review round 5 (D8). RED on head `dbfa3223` with each fix reverted in turn: `support-draft-round5.test.ts` failed 3 of 4. Another user's first render returned the previous user's text (`actual 'Không in được nhãn GHN'`, `expected ''`). A reopened form sent a second DELETE after the first was confirmed (`[GET, PUT, DELETE, DELETE]`, `expected [GET, PUT, DELETE, GET]`). The post-create DELETE's 204 was applied after another session was stored (`actual null`, `expected 'm:u'`). The unconfirmed-DELETE retry case passes on both. GREEN: 4 pass, 0 fail; machine 21, store 6, round 2 5 and round 4 5 still pass.

```sh
pnpm --filter @shipde/web exec tsx --test src/tests/support-draft-round5.test.ts
```

Review round 6 (D8). API RED on head `94fd0681` (service reverted, tests new): `drafts-tombstone.unit.spec.ts` failed 2 of 6. A DELETE naming version 1 erased the newer draft at version 3 (`expected a 409`), and a repeated discard moved the tombstone again. GREEN: 6 pass, 0 fail; `drafts.forms.unit.spec.ts` 2 pass (malformed `?version` is a 400). The new P0 case in `drafts-tombstone.supertest.spec.ts` (decoded 204 dropped, tab B saves, tab A's retry gets 409 with `current_version: 3`, a repeat after success writes nothing, malformed versions 400) and the updated AC-06/AC-08 cases are type-checked; CI runs them against PostgreSQL. Web RED on head `94fd0681` (draft-api, machine and store reverted): `support-draft-round6.test.ts` failed 3 of 3 store cases (the retry sent `DELETE` without a version, the lost own save was offered, Alice's retry did not run); with only the per-owner map reverted the P1 case failed (`actual 'GET'`, `expected 'DELETE?version=1'`); with only the content check reverted the lost-own-save case failed. GREEN: 4 pass, 0 fail; machine 21, store 6, round 2 5, round 4 5 and round 5 4 still pass.

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts-tombstone.unit.spec.ts
```

Review round 7 (D8). The round-6 client cleanup (`draft-pending.ts`, the post-create DELETE, its retry and `verifyDiscard`) is removed; `support-draft-round6.test.ts` is removed with it (its prompt-discard case moved to `support-draft-machine.test.ts`; the round 5 cases of the post-create DELETE are removed). Web RED on head `90cee263` (a detached copy, the reviewer's two interleavings against the round-6 store, `bun test`): 0 pass, 2 fail. P0: after a lost 204 and tab B's identical text saved as version 3, the store sent `GET,PUT,DELETE?version=1,DELETE?version=1,GET,DELETE?version=3`. P1: with PUT `A` committed as version 2 (answer lost) and `B` submitted, the next read offered `A` (`A must not be offered after B was submitted`). GREEN on the new head: `support-draft-round7.test.ts` 3 pass, 0 fail (no request after the ticket and tab B's draft offered; the in-flight PUT `A` carries the writer the create names and its late answer drops; the create body carries the claim fixed at submit and a replay resends it unchanged); machine, store, round 2, round 4 and round 5 still pass (39 in total, `bun test`). Interaction specs (stubbed transport, `--workers=1`): `support-draft` and `support-request` 16 passed, 0 failed, 0 skipped; the submit test now checks that the create carries `draft_version` (the last saved version) and the form's `draft_writer`, that every PUT carries that writer, and that no DELETE follows the ticket. API: `drafts-submit.unit.spec.ts` (6 cases: tab B's identical newer draft kept; a draft started after the ticket kept; a save of the form committed before the create discarded; one landing after it refused with `DRAFT_DISCARDED`; a tombstone even with no draft known; a restored draft discarded at its version), the new case in `support.create.unit.spec.ts` (discard only in the creating transaction, never on a replay, strict claim, rolled back with the ticket) and `drafts-submit.supertest.spec.ts` (the P0 and both P1 orders over HTTP, a replayed create, a 400 claim) are RED by construction on `90cee263` (no `discardSubmitted`, the create rejected `draft_*` keys). They run in CI: the API specs import `auth.service.ts`, whose value import of the `AppConfig` type does not load under Bun, and local Node is not used this round.

```sh
bun test apps/web/src/tests/support-draft-round7.test.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts-submit.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts-submit.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/support/support.create.unit.spec.ts
```

Review round 8 (D8). Web RED on head `4e3d46b3` with the fixes reverted in place (`bun test`): `support-draft-round8.test.ts` 1 pass, 3 fail. P1-1: a tab whose stored session had moved to Bob still sent Alice's POST (the test waited on it), and Alice's 401 cleared Bob's session (`Bob's session is not cleared by Alice's 401`). P1-2: after a lost create answer, leave and reopen, the tombstone's answer re-sent the submitted text (`GET,POST,PUT,PUT`, expected `GET,POST,PUT`). GREEN: 4 pass, 0 fail (no POST from a stale tab; a 401 signs out only for the stored token; the submitted text is cleared on the tombstone and never re-saved, new text starts from the tombstone's version; a tombstone for text never sent in a create still continues the draft); machine, store, round 2, 4, 5 and 7 still pass (43 in total). Interaction specs (stubbed transport, `--workers=1`): `support-draft` and `support-request` 16 passed, 0 failed, 0 skipped.

```sh
bun test apps/web/src/tests/support-draft-round8.test.ts
```

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
pnpm test:specs
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts.forms.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/drafts/drafts.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach Supertest results from the isolated gate and the `pnpm ai:check` summary.
- [ ] Codex records an exact-head verdict. This document carries no approval.
- Review round 1 (Codex, `547742c7`): CHANGES_REQUIRED, four P1. (1) A leave during a save lost newer text. (2) The conflict prompt moved the base version, so a re-sign-in saved over the newer draft. (3) A failed DELETE counted as discarded. (4) A malformed 409 was accepted. Fixed per D9 and D10 with a state machine, a unit test per transition and the four repros.
- Review round 2 (Codex, `11cb13b2`): CHANGES_REQUIRED, four P1. (1) The post-create discard aborted the in-flight PUT and sent DELETE at once, so the PUT could recreate the draft. (2) A 403 on the prompt's discard left buttons enabled that the machine ignored, locking the form. (3) The null-version retry could repeat without user input. (4) A 200 with other text counted as a confirmation. Fixed per D8 and D9: PUTs are never aborted and the DELETE waits for their answer; `choices()` drives both the machine and the prompt, and a blocked prompt still closes; one automatic retry per user action; a 200 must echo the text sent.
- Review round 3 (Codex, `23629112`): CHANGES_REQUIRED, one P1. A PUT whose connection failed could still be applied after the post-create DELETE and recreate the draft, so reopening the form offered the submitted ticket's text. Fixed per D8: a submitted-text guard on every draft read (fingerprints of the ticket's text and lost PUT texts, bound to `merchant:user`, 7 days) and one follow-up read after a lost PUT; the ordering residual and a server-side tombstone follow-up are recorded.
- Review round 4 (Codex, `03ab9f42`): CHANGES_REQUIRED, one P0 and two P1. (P0) The guard's cleanup read the remembered text and then sent an unconditional DELETE, so a newer draft another tab saved in between could be erased after its 200. (P1) That DELETE went out after a read whose session had changed meanwhile, before the queue re-checked the stored token and shop. (P1) A fresh tab still offered a draft recreated by a lost PUT. Fixed per D8 on the server: every DELETE keeps a tombstone held for the draft lifetime that refuses any save not based on its version (409 `DRAFT_DISCARDED`); a new draft starts only from `discarded_version`. The client guard, its cleanup DELETE and its follow-up read are removed, so every draft request is a single request sent right after the session check, and the web never deletes a draft it reads.
- Review round 5 (Codex, `dbfa3223`): CHANGES_REQUIRED, two P0 and one P1. (P0) The form rendered the module snapshot before the owner switched in an effect, so another user briefly saw the previous user's text or prompt. (P0) A reopened form queued a second DELETE that still went out after the first was confirmed, erasing a draft another tab saved against the tombstone. (P1) The post-create DELETE's answer was applied after the stored session changed. Fixed per D8: an owner-checked render selector, the retry DELETE skipped once the earlier one is confirmed, and the answer applied only while its session is stored.
- Review round 6 (Codex, `94fd0681`): CHANGES_REQUIRED, one P0 and one P1. (P0) After a decoded 204 dropped because the same user signed in again in another tab, the retry before the next read sent an unconditional DELETE that erased the newer draft saved in that tab. (P1) The pending post-create discard held one identity, so another user's submit replaced it and the first user's text was offered on return. Fixed per D8 at the root: the DELETE names the version it discards and the server keeps a newer draft (409 `CONFLICT`, nothing written), an already applied discard is a no-op, and pending discards are kept per `merchant:user`.
- Review round 7 (Codex, `90cee263`): CHANGES_REQUIRED, one P0 and one P1. (P0) After a lost 204, the retry's 409 and a content-matching read scheduled a DELETE of tab B's newer draft with identical text. (P1) A PUT of text `A` committed before the create (answer lost) failed the content match against the submitted `B` and was offered back. Fixed per D8 at the root: the create discards the draft in its own transaction (`draft_version`, `draft_writer`; a newer draft of another writer is kept, a replay discards nothing), late saves are refused by the tombstone, and the client post-create DELETE, its retry, the pending-discard map and the content match are removed.
- Review round 8 (Codex, `4e3d46b3`): CHANGES_REQUIRED, two P1. (P1) The draft-discarding create POST skipped D8's stored-session checks, so a stale tab could create a ticket and clear its draft after another tab signed in, and its 401 could clear the newer session. (P1) After a lost create answer, leaving and reopening lost the form-local uncertain state; the unpaused autosave met `DRAFT_DISCARDED` and re-saved the submitted text at the tombstone's version. Fixed per D8: the create passes the same stored-session check as every draft request and signs out on 401 only for the stored token; the store keeps the create marker and a tombstone for that text clears it instead of re-saving.
- Review round 9: pending.
- [ ] Record READY-to-merge time, repair rounds and cleanup in the PR receipt.

## Residual limitations

Only the support request form autosaves (B). A full page reload while signed out loses text typed after the last autosave (at most about one second of typing), by design (D8). Expired drafts keep their text for up to one purge interval (10 minutes) plus any backlog beyond 5,000 rows per run, although they are never returned. Purge audit rows are platform-level, so a shop's own audit view does not list them. Discarded rows remain as empty tombstones, one per user and form, to keep versions unique. A save whose connection was lost and that arrives after a discard is refused by the held tombstone (D8). For the draft lifetime after any discard, the first save of a new draft takes one extra round trip (`DRAFT_DISCARDED`, then the save with `discarded_version`). A discard by a user who never had a draft leaves an empty tombstone row. A created ticket leaves a held tombstone even when the user had no draft, and another open tab of the same user whose draft the ticket discarded gets `DRAFT_DISCARDED` on its next save (its text is then saved again once from `discarded_version`, D9). A draft that another tab saved on top of the version the submitting form knew is kept, by design, even when its text equals the ticket's (D8, round 7).
