# FEAT-QTE-MAP-E — GHN stations

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-QTE-MAP-E |
| Feature ID | FEAT-QTE-MAP (child E) |
| Status | READY_FOR_CODEX |
| Delivery order | 431 |
| Dependencies | FEAT-CAR-02, FEAT-CAR-10 |
| Assigned author | Codex, direct operator assignment |
| Difficulty | L4 |
| Reuse Decision | IN_REPO |
| Risk | HIGH — shop-scoped carrier credentials |
| Allowed paths | apps/api/src/ghn/, apps/api/src/carrier-accounts/, apps/api/test-manifest/, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/openapi.ts, this Work Item and its delivery register row |
| Branch | feat/1211-qtemap-e |
| Base SHA | b3fd125114f8979e735eb02c97d1513dcb9c4743 |
| Reviewer | Independent cross-family reviewer pending |
| Pull Request | Local delivery per operator |

## Business outcome and source references

A shop may look up GHN drop-off stations using its own connected account for SCR-QUOTE-01. DEC-002 and FEAT-CAR-02 govern account ownership. The owner-approved FEAT-QTE-MAP design v3 and Task E specify provenance and entitlement handling. [GHN station/get](https://developer.ghn.vn/vi/docs/master-data/get-station)

## Preconditions, author boundary and scope

Use the existing live connector, origin restrictions, vault and per-account fallback read permission (`iam:carrier_catalog:read`). Query GHN for offset 0 and limit 50. Return validated locations, a source and fetch time. Screen interaction, distances and warehouse coordinates belong to downstream tasks.

## Acceptance matrix

| ID | Scenario | Expected outcome | Evidence |
|---|---|---|---|
| E1 | GHN returns stations, partial fields or an empty list | Project only carrier fields, omit invalid coordinates, retain source and timestamp | Client unit, HTTP |
| E2 | GHN refuses access or returns invalid data | Dedicated permission error without retry, safe carrier refusal text, retryable outage for invalid envelopes or 5xx | Client unit, HTTP |
| E3 | Repeated account, district and ward lookup | Cache successful responses for 24 hours and retain the original fetch time | Client unit |
| E4 | Foreign tenant, restricted grants, expired session, unsupported carrier or invalid query | Enforce live account scope and return canonical errors before disclosure | Supertest |

## Task breakdown and constitution check

Write fixtures and HTTP assertions first, then implement the transport projection, cache and authorized query. Regenerate contracts and exercise consumers. Keep credentials and contact emails out of responses. This read has no money, command or reconciliation effects.

## WHERE

- `apps/api/src/ghn/ghn-client.ts:46` owns the allowlisted transport.
- `apps/api/src/ghn/ghn-credentials.ts:22` opens shop-scoped credentials.
- `apps/api/src/carrier-accounts/carrier-account-scope.ts:98` filters account reads.

## Verify & RED

From `apps/api`, `bun test ./src/ghn/ghn-stations.unit.spec.ts` failed on the missing client. The new HTTP assertion failed with 404 for the missing route, then the scoped operator test caught a 403 under the account-management permission.

## Verification commands

- From `apps/api`, `bun test ./src/ghn/ghn-stations.unit.spec.ts ./src/ghn/ghn-client.unit.spec.ts ./src/ghn/ghn-module.unit.spec.ts ./src/quotes/ghn-quote-client.unit.spec.ts` passed 42 tests. `bun test ./src/carrier-accounts/carrier-account-options.supertest.spec.ts` passed 3 on disposable PostgreSQL with the real vault and a fixture GHN transport.
- API `bun run lint` and `bun run typecheck:spec` passed. Root `bunx tsgo --noEmit -p apps/api` and `bunx tsgo --noEmit -p apps/web` passed.
- `bun run contract:generate`, contracts build, `bun run contract:check`, `bun run format:check`, `bun run security:secrets` and `git -c safe.directory=* diff --check` passed.

## Review record, receipt and residual limitations

Independent review and merge receipt pending. The cache is bounded per API process and a restart refetches from GHN. The operator observed HTTP 422 SECURITY_CHECK_FAILED on staging on 2026-12-11. Live success requires GHN to grant station access.
