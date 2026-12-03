# TASK-AI-274 — Query strings are parsed without the 1000-key cap

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-274` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 401 |
| Base | `8e68ee76` |
| Difficulty | L1 |
| Risk | Tier B security fix: changes only how the API parses `req.query`. Separators, decoding, repeated keys as arrays and the null-prototype result are unchanged; only pairs after the 1000th are now kept instead of dropped. Schema, OpenAPI, contracts and responses are unchanged. |
| Reuse Decision | IN_REPO: Node's `node:querystring.parse`, the function Express 5's 'simple' parser already calls, with `maxKeys: 0`. No new dependency. |
| Assigned author | Claude |
| Reviewer | Codex or Claude, independent, exact head |
| Branch | `fix/api-query-parser-no-key-cap` |
| Allowed paths | `apps/api/src/query-parser.ts`, `apps/api/src/query-parser.unit.spec.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/015-query-parser.txt`, `apps/api/src/tracking/tracking.unit.spec.ts` (fake-app fixture only), this Work Item and its register row |

## Outcome

The API ran on Express 5's default 'simple' query parser, which is `querystring.parse(str)` with Node's default
`maxKeys` of 1000. Every pair after the 1000th (empty `&` segments count) was silently dropped, so
`?period=a&<999 fillers>&period=b` reached a route as a single `period` and the per-route repeated-key and unknown-key
checks reviewers rely on were bypassed.

`apps/api/src/query-parser.ts` adds `parseQueryWithoutKeyCap` (`querystring.parse(s, '&', '=', { maxKeys: 0 })`) and
`applyQueryParser(app)`, which sets it as the Express 'query parser'. `applyBodyParsers`, which `main.ts` and the HTTP
specs already share, installs it first, so production and every supertest that mirrors bootstrap parse `req.query` the
same way.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | A key repeated after 1100 empty `&` segments, or after 1100 distinct filler keys, is still seen as repeated (`['a', 'b']`). | unit: `apps/api/src/query-parser.unit.spec.ts` |
| AC2 | On ordinary queries the parser returns exactly what the simple parser returns (decoding, repeated keys, bracket keys kept literal, invalid `%FF` kept, empty keys and values, null prototype). | unit: `apps/api/src/query-parser.unit.spec.ts` |
| AC3 | Through a real Express 5 app, the default parser hands the route `period: 'a'` for the padded query; after `applyQueryParser` the same request yields `period: ['a', 'b']`. | unit: `apps/api/src/query-parser.unit.spec.ts` (in-process server on 127.0.0.1, no shared services) |
| AC4 | `main.ts` and HTTP specs get the parser through the shared `applyBodyParsers`. | Diff review: `apps/api/src/body-parsers.ts` |

## Notes

- Decision: `maxKeys: 0` (no cap) rather than a higher cap. A cap of N would reopen the same bypass at N; the work is
  bounded by the URL itself, which Node's HTTP parser already limits (16 KB headers by default).
- Decision: installed in `applyBodyParsers` instead of a second call site, because that function is already the one
  place `main.ts` and the HTTP specs share for request parsing; `main.ts` needs no edit.
- Decision: the 'extended' (`qs`) parser is not used: it changes semantics (nested objects, array indices) for every
  existing route.
- Routes that read the raw URL themselves are unaffected and keep their own checks.
- Decision (round 1 fix): `applyQueryParser` stays strict (it requires `app.set`). The only fake app that runs
  `applyBodyParsers` (`apps/api/src/tracking/tracking.unit.spec.ts` `firstMiddleware`) now implements `set` as a
  recorder and asserts the 'query parser' setting was installed. Every other caller of `applyBodyParsers` builds a
  real Nest Express app (supertest specs, `raw-imports.supertest-support.ts`, `shipment-create-fixture.test.ts`), and
  specs that call a `register*` function directly never reach `applyQueryParser`.

## WHERE (key files and lines)

- `apps/api/src/query-parser.ts:11-13` the parser; `:21-23` `applyQueryParser`.
- `apps/api/src/body-parsers.ts:43` `applyBodyParsers` installs it first.
- `apps/api/src/query-parser.unit.spec.ts:32-40` AC1, `:42-54` AC2, `:56-59` AC3.
- `apps/api/test-manifest/015-query-parser.txt` wires the spec into `pnpm --filter @shipde/api test`.

## Verification commands

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/query-parser.unit.spec.ts
pnpm --filter @shipde/api typecheck
pnpm exec oxlint apps/api/src/query-parser.ts apps/api/src/query-parser.unit.spec.ts apps/api/src/body-parsers.ts
pnpm exec biome format apps/api/src/query-parser.ts apps/api/src/query-parser.unit.spec.ts apps/api/src/body-parsers.ts
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-274 --file docs/product-spec/work-items/TASK-AI-274.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/query-parser.unit.spec.ts
```

Round 1 fixture fix:

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking/tracking.unit.spec.ts
```

| Step | Evidence |
| --- | --- |
| RED (head `45e901f3`) | 10/11; AC-TRK-04-04 "an undecodable id is rewritten" throws `TypeError: app.set is not a function` at `applyQueryParser`. |
| GREEN (fixture implements `set`) | 11/11, and the fixture asserts the 'query parser' setting is a function. |

RED: the AC3 test asserts the default Express parser yields `period: 'a'` for the padded query (the bug, observed on
`origin/main`'s Express 5.2.1). GREEN: 4/4 pass, and the installed parser yields `['a', 'b']`.

## Review history

| Round | Head | Verdict | Findings and fixes |
| --- | --- | --- | --- |
| 1 | `45e901f3` | CHANGES_REQUIRED (Codex) | P1: `applyBodyParsers` now needs `app.set`; the fake app in `tracking.unit.spec.ts` lacked it, so AC-TRK-04-04 threw. Fixed by adding a `set` recorder to the fixture (production unchanged and strict) plus an assertion that the query parser is installed. Grep found no other fake app reaching `applyBodyParsers`. |
| 2 | pending | pending | |
