# GOAL-PRODUCTION-READINESS-3 — Exercise Phase 4 edge behavior under bounded local load

## Control

| Field | Value |
|---|---|
| Work Item ID | `GOAL-PRODUCTION-READINESS-3` |
| Feature ID | `GOAL-PRODUCTION-READINESS` |
| Status | `READY_FOR_CODEX` |
| Delivery order | `409` |
| Dependencies | None. The fixture runs independently of the edge draft. |
| Assigned author | Codex, local implementation by operator request |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | Fixture-only execution |
| Allowed paths | `infra/prod/load/**`, `docs/product-spec/work-items/GOAL-PRODUCTION-READINESS-3.md`, own row in `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv` |
| Reviewer | Independent cross-family reviewer pending controller routing |
| Branch | `feat/goal-production-readiness-3-load-verification` |
| Base | `fc18f7aebabc9a449fe8cd70720983586a707f93` |
| Checkout | `.worktrees/20261206-infra-load-verification` |

## Business outcome

An operator can exercise private API readiness, edge routing and cache isolation under two bounded local loads, inspect measured results and reproduce a threshold failure.

## Source references and dependencies

- `GOAL-AUTOCLAW-REPOS-8`, “grafana/k6” execution record, establishes the governed namespace and native k6 precedent.
- Adjacent `20261206-infra-edge-topology/infra/prod/README.md`, “Listener contract”, and its draft Caddyfile (SHA-256 `948599624a16690848e490e71d97ce6456e3ee39ae40907d6a89fa122494830d`). Read-only design input.
- Operator authorizes the standalone loopback fixture and its delivery row under `GOAL-PRODUCTION-READINESS`. Existing health smoke, protected CI and deployment are outside scope.

## Acceptance matrix

| ID | Observable outcome | Evidence |
|---|---|---|
| AC1 | Smoke and stress send a finite number of read-only requests to owned loopback listeners. Arbitrary destinations and load overrides are refused. | Native integration runs and rejected arguments |
| AC2 | Direct readiness requires healthy dependencies. Host-specific routing distinguishes API, Web, bridge, static asset and denied paths. Private responses forbid shared caching. | Per-check counts in k6 reports |
| AC3 | Broken private caching and a redirect fail thresholds. The redirect destination receives zero requests. An operator can tighten the latency budget. | Native negative report and exit status |
| AC4 | Runbook states bounds, reproduction and the fixture evidence boundary. | Docs inspection |

## WHERE

- `infra/prod/load/run.mjs:1`
- `infra/prod/load/workload.js:1`
- `apps/api/src/health/health.controller.ts:22`
- `apps/api/src/health/health.service.ts:17`

## Verify & RED

`bun infra/prod/load/run.mjs smoke --invalid` must produce a measured semantic failure with native k6 exit 99. The same workload against the healthy fixture must exit 0.

## Verification commands

- Windows, Bun 1.4.5 and native k6 2.3.0. The runbook at `infra/prod/load/README.md` documents each profile and how to retain its structured report offline.
- `bun infra/prod/load/run.mjs smoke --invalid --save` exited 99. RBAC readiness, shared caching on the API response and bridge status/body each failed twice over 18 requests. The redirect sink received zero GETs.
- `bun infra/prod/load/run.mjs smoke --save` exited 0 (18 requests and 22 passing checks). `bun infra/prod/load/run.mjs stress --save` exited 0 (258 requests and 352 passing checks).
- `bun infra/prod/load/run.mjs smoke --p95-ms 0.01 --save` exited 99 with every semantic check passing. Only the latency threshold failed.
- Separate refusal probes for `--url`, `--vus`, zero latency budget and inherited `SHIPDE_K6_BASE_URL` exited 1 before fixture creation. Setting inherited `K6_NO_THRESHOLDS=true` and `K6_VUS=80` still produced 18 requests and native exit 99 on the invalid fixture.
- `python docs/product-spec/scripts/validate_docs.py` passed. Delivery order 409 occurs once.
- `node tools/ai-brain/validate-work-item.js --wi GOAL-PRODUCTION-READINESS-3 --file docs/product-spec/work-items/GOAL-PRODUCTION-READINESS-3.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict` returned `ready: true` with zero warnings or errors.
- Biome 2.6.9 checked all three fixture scripts. Native Gitleaks found zero secrets across the changed files and commit range. `git diff --check` passed. The file list and unfiltered Git blob hashes under `tools/k6/` match the base.

## Residual limitations

Single-process synthetic fixture only. Assembly behavior, failover, replica distribution and production capacity require separate evidence.
