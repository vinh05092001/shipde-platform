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
| Allowed paths | `apps/api/src/drafts/**`, `packages/config/src/drafts.ts` and `packages/config/src/index.ts` (A2 lifetime setting), `.env.example` (A2), `apps/api/src/app.module.ts`, `apps/api/src/main.ts` (draft body parser registration), `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261202160000_feat_com_08_form_drafts/**`, `prisma/migrations/20261205123700_feat_com_08_draft_tombstone/**` and `apps/api/test-manifest/210-drafts.txt` (B review round 4, D8 server tombstone), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, `apps/web/src/features/support/**` and `apps/web/e2e/support-*` (B), `apps/web/playwright.interactions.config.ts`, `apps/web/src/tests/support-draft-*` and `apps/web/package.json` (B unit tests), this Work Item, its register row and its traceability row. |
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
8. **D8 — Web copy and owner binding (B).** The typed text and its draft version live in module memory only (`draft-store.ts`), never in browser storage, so a shared terminal keeps nothing after a reload and the AppShell remount on sign-out keeps the text. The text belongs to the shop and user who typed it (`merchant:user`): after a 401, a sign-in by the same user in the same shop sends it with the version it was based on; another user or shop finds an empty form and the text is dropped unsent. Every draft request and answer is bound to the session's token and shop and checked against the stored session before it is sent and when it returns, so another tab's sign-in never receives it; a 401 signs out only if the token that got it is still the stored one. Draft requests run one at a time, so the discard after a created ticket always follows the last save. Review round 2: a PUT is never aborted, because aborting stops only the browser's wait and not the server, so a DELETE sent after the abort could commit first and the PUT recreate the draft. The post-create DELETE is sent only after the in-flight PUT's answer (or its network failure) has arrived; saves not yet sent are dropped. This ordering keeps a PUT answer from arriving after the DELETE from this tab. Rejected alternative: aborting the PUT (the reviewed race). Round 6 adds a version to the DELETE (below). Rejected alternative: sessionStorage or localStorage copies, which a later user of the same browser could read. Review round 3: ordering cannot be guaranteed across a lost connection. A PUT whose connection failed may still be applied by the server after the post-create DELETE (204), and with `version: null` against the tombstone it recreated the draft. Round 3 added a client fingerprint guard. Review round 4 found it insufficient (a fresh tab has no memory of it) and harmful (its cleanup DELETE could erase a newer draft another tab saved between the read and the DELETE, and it went out after the queue's session check), so round 4 closes the race on the server and removes the client guard, its follow-up read and its sessionStorage entry. Server rule (minimal): every DELETE ends the draft as a tombstone under a new version (`version + 1`, or 1 when no row existed, so it is kept even without a draft) and holds it for the draft lifetime (`discarded_until`, FORM_DRAFT_TTL_DAYS after the DELETE, migration `20261205123700_feat_com_08_draft_tombstone`). While held, a save whose `version` is not the tombstone's gets `409 DRAFT_DISCARDED` in the canonical envelope with `current_version: null` and `discarded_version`, and changes nothing. Every save sent before the DELETE carries `null` or an earlier version, so a late one can never recreate the draft. The explicit new-draft flow is a save with `version = discarded_version`, a number only obtainable from an answer after the DELETE; it takes the next version and clears the hold. A later DELETE moves the tombstone version again, so even a lost restart save is refused. After the hold ends, `version: null` starts a draft as before (D4). Only discarding a live draft is audited (D5). The web treats `DRAFT_DISCARDED` as "no draft": nothing is read or offered, and the text is sent again once with `discarded_version` as its base (the one automatic retry of the user action, D9); an off-contract `DRAFT_DISCARDED` is a failure and never leads to a write. Every draft request is a single request sent right after the queue checks the attached and stored token and shop; the post-create DELETE checks the stored session right before it is sent. Rejected alternatives: keeping the client guard (fresh tab, the P0 erase), a short fixed hold (a lost PUT can arrive later), and refusing only `version: null` (a lost save based on the tombstone's own version would still recreate it). Review round 5: the form renders only a snapshot whose `merchant:user` is the signed-in one, checked during render (`ownedDraft`, the `useSyncExternalStore` selector), because the store takes a new owner only in an effect after the commit; signed out, the kept text stays visible and locked. The DELETE retried before a read is sent only if the post-create DELETE queued before it has not been confirmed by then; once a 204 confirmed it, no second DELETE goes out, so it cannot erase a draft another tab saved against the tombstone in between. The post-create DELETE's answer is applied only while its token and shop are still the stored session; otherwise it is dropped and the next read of that user retries. Review round 6 (chosen, replacing the round-5 rejection of a versioned DELETE): every DELETE names the version it discards, `?version=N` for the draft the client last saw (absent when it knows no live draft; malformed or repeated is a 400). The server writes the tombstone only when the live draft has that version, or when no live draft exists. A live draft of any other version is newer (another tab, or the same user signed in again with a fresh token) and is kept: `409 CONFLICT` in the canonical envelope with `current_version`, nothing written. A repeat of a discard that succeeded finds its held tombstone (newer than the named version, or any held tombstone when no version is named) and is a 204 that writes nothing; a DELETE naming the held tombstone's own version moves it, so a lost restart save is still refused. So a retried DELETE, whether its first answer was lost on the network or a 204 dropped after a session change, can never erase a newer draft. The client sends the version of the draft holding the ticket's text (the prompt's discard sends the offered draft's version). When the last PUT's answer was lost, that version is unknown: the DELETE then gets 409, and the next read for that user decides by content: a draft holding exactly the created ticket's text (this tab's own lost save) is discarded at the version read and never offered; any other text is a newer draft, the pending discard ends and the draft is offered. A 409 on the prompt's discard reads the newer draft and offers it. Unconfirmed post-create discards are kept per `merchant:user` (`draft-pending.ts`), so another user's submit on the same browser never replaces one. Rejected alternatives: further client-only ordering (a 204 dropped after a session change still led to an unconditional retry), and `If-Match` (a query parameter keeps the conditional in the contract's own parameter list and needs no ETag on reads).
9. **D9 — Choices (B).** After sign-in, a saved draft and an empty form show "Khôi phục bản nháp" with the saved time: restore, or discard (DELETE). A 409 reads the newer draft and shows it: use it, or keep the typed text (saved over it with the newer version). While either choice is open, the fields and submit are locked so neither text is overwritten unseen. A 409 with `current_version: null` starts a new draft once. "Đã lưu bản nháp" appears only after a 200 for exactly the text on screen. Autosave waits 1 s after typing stops and flushes on leaving the form or hiding the page; it pauses while a create is pending or uncertain. Review round 1 tightened four rules. Leaving never erases unsent text: a flush during a save in flight sends the latest text right after it, and the text is forgotten only after the server confirms it. The base version moves only on a 200, a strict 409 `null`, a read equal to the text, a confirmed discard or the user's own choice, so an open conflict survives a re-sign-in instead of being saved over. Only a 204 (or a canonical 404) counts as discarded: a refused discard keeps the prompt with an error and can be retried, and a refused post-create discard is retried before the next read for that user, which offers nothing until it succeeds. Every error body is decoded strictly against `ErrorResponse` (`code`, `message`, `retryable`, `meta.correlation_id`; a 409 also needs `CONFLICT` and `current_version`); an off-contract answer is an error state and never leads to a write. 401 and 403 still decide on the status alone. Review round 2 tightened three more. A 200 confirms a save only when its returned fields equal the text sent; any other text keeps the local copy, its base version and the unsaved state, shows the save error and is never forgotten. The automatic retry after a 409 is budgeted once per user action (typing, a prompt choice, a sign-in) across the whole chain: a 409 `null`, or a 409 followed by a read that finds no draft, sends the text again once; a second one stops autosave with the save error until the user acts again. A 403 on the recovery prompt's discard (the user may no longer keep drafts) still leaves the prompt actionable: restore takes the saved text into the form and discard closes the prompt without another request, the server draft then ends with its lifetime (D3). The prompt enables exactly the choices the machine accepts (`choices()`), checked by a test over every prompt state and choice.
10. **D10 — Draft state machine (B, review round 1).** `draft-machine.ts` holds every transition as a pure `step(state, event)` that returns the next snapshot and its effects (timer, read, save, discard, forget); `draft-store.ts` only runs those effects and binds them to the session. Each transition has a unit test. Rejected alternative: patching the four paths in the imperative store, which left the same classes of bug possible on the other paths.

## Author boundary and scope

In scope for A2: the `FORM_DRAFT_TTL_DAYS` setting, the scheduled purge with its audit row, a unit spec and a job + PostgreSQL Supertest for AC-11. In scope for A1: `GET`, `PUT` and `DELETE /api/v1/drafts/{form_key}`, the `form_drafts` table, OpenAPI and generated contract types, and tests for AC-01 to AC-08. In scope for B: autosave, the recovery and conflict prompts and the discard after a created ticket on `/support/new`, with stubbed-transport interaction specs for AC-09 and AC-10. Out of scope: further forms, configurable lifetime and purge (A2), drafts for shipment or order commands that have their own `DRAFT` domain state (FEAT-SHP-01), and any submit behaviour.

## Business rules and edge cases

- Identity and shop come from the live session only. A different user, or the same ID under another shop, gets the same 404 as a missing draft.
- Read and discard need the form capability as well as save, so revoked access cannot recover stale input.
- An expired or discarded row (ended at the epoch) is treated as absent for read and version checks. After expiry a new save with `null` continues at the next version (D4). For the draft lifetime after a discard, only a save sending the tombstone's `discarded_version` starts a new draft; any other gets 409 `DRAFT_DISCARDED` (D8).
- Discard names the version it discards (`?version=N`, absent when no live draft is known). A live draft of another version is newer and is kept (409 `CONFLICT`, `current_version`). Otherwise it is 204 whether or not a draft existed, clears the stored fields at once and leaves a held tombstone; repeating a discard that succeeded writes nothing (D8, round 6).
- An empty field set is a valid draft. Submit rules (minimum lengths, linked records) are not applied to drafts.

## API, event and data impact

`form_drafts (merchant_id, user_id, form_key)` primary key, `fields` JSONB, `version`, `expires_at`, nullable `discarded_until` (B round 4, D8), timestamps, foreign keys cascading from merchant and user, index on `expires_at` for the A2 purge. The response is `{ data: { form_key, version, fields, saved_at, expires_at }, meta: { correlation_id } }`. A save refused by a held tombstone gets 409 with `error.code` `DRAFT_DISCARDED`, `current_version: null` and `discarded_version`. No event, worker or outbox.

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
- `apps/web/src/features/support/draft-machine.ts` — B: the draft state machine (D10). `draft-store.ts` — memory-only text, owner binding, serial request queue, 401 sign-out; runs the machine's effects. `draft-api.ts` — closed-schema decoding, including `DRAFT_DISCARDED`. `DraftPrompt.tsx` — recovery and conflict choices, saved-state line. `useSupportDraft.ts` — attach, pause and flush. `NewSupportRequest.tsx` — discard after a created ticket.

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
pnpm --filter @shipde/web exec tsx --test src/tests/support-draft-round6.test.ts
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
- Review round 7: pending.
- [ ] Record READY-to-merge time, repair rounds and cleanup in the PR receipt.

## Residual limitations

Only the support request form autosaves (B). A full page reload while signed out loses text typed after the last autosave (at most about one second of typing), by design (D8). Expired drafts keep their text for up to one purge interval (10 minutes) plus any backlog beyond 5,000 rows per run, although they are never returned. Purge audit rows are platform-level, so a shop's own audit view does not list them. Discarded rows remain as empty tombstones, one per user and form, to keep versions unique. A save whose connection was lost and that arrives after a discard is refused by the held tombstone (D8). For the draft lifetime after any discard, the first save of a new draft takes one extra round trip (`DRAFT_DISCARDED`, then the save with `discarded_version`). A discard by a user who never had a draft leaves an empty tombstone row. When the last save's answer was lost before a ticket was created, discarding that save takes a 409 and a read on the user's next visit to the form; if the user never returns, the draft holding the ticket's text ends with its lifetime (D8, round 6). A newer draft whose text is identical to the created ticket's is treated as the ticket's own and discarded.
