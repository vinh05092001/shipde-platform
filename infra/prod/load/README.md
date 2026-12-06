# Phase 4 local k6 smoke and stress

Run from the repository root with Bun and native k6 on PATH. Bun starts and closes one disposable fixture with separate private API and edge listeners. Each listener binds an OS-assigned port on `127.0.0.1`. The fixture requires no credentials, database, Docker or WSL.

```powershell
bun infra/prod/load/run.mjs
bun infra/prod/load/run.mjs stress
bun infra/prod/load/run.mjs smoke --invalid
$LASTEXITCODE # expect 99
bun infra/prod/load/run.mjs smoke --p95-ms 0.01
$LASTEXITCODE # 99 in the captured Windows run
```

| Profile         | Concurrent VUs | Rounds per VU | Total GETs including 2 preflight probes |
| --------------- | -------------: | ------------: | --------------------------------------: |
| Smoke (default) |              1 |             2 |                                      18 |
| Stress          |              4 |             8 |                                     258 |

Each VU sends eight sequential GETs per round, then sleeps 250 ms. Requests time out after one second. k6 caps the scenario at 30 seconds with one second of grace. The runner gives the k6 run a 45-second deadline. Stress is a short concurrent burst.

Use the Bun runner as the entry point. It accepts the two named profiles, `--invalid`, `--p95-ms` and `--save`. Destination, port and load flags are rejected. Remove `SHIPDE_K6_BASE_URL` and `SHIPDE_K6_PORT` if set for the existing health smoke. The runner supplies a clean k6 config and excludes inherited proxy, output and k6 option variables. Usage reporting and redirects are disabled. The host names below travel only in HTTP Host headers. Both listeners must return this run's fixture identifier before load starts.

## What a round verifies

| Surface                                                                                 | Expected behavior                                                                                                                                                              |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Private API `/health/ready`                                                             | HTTP 200, service `api`, status `ok`, and database, Redis, storage and RBAC checks all `up`. Checked before admission and in every round.                                      |
| `api.test/api/v1/example`, `console.test/settings/shop`, `console.test/api/admin/shops` | Each returns 200 and its own fixture body. Private responses require `Cache-Control: no-store` and omit CDN-Cache-Control, Cloudflare-CDN-Cache-Control and Surrogate-Control. |
| `console.test/_next/static/phase4.js`                                                   | Exact fixture asset bytes and `public, max-age=31536000, immutable`.                                                                                                           |
| API host `/health/ready`, Web host `/api/v1/example`, unknown host `/api/v1/example`    | Each returns 404 with the private cache policy. k6 expects 404 only on these probes.                                                                                           |

The default latency threshold is `p(95)<200` ms across all GETs. Set `--p95-ms` to a positive decimal up to 2000 to change it. Exact request and iteration counts, all semantic checks and zero unexpected HTTP statuses also gate the exit code. These are local test budgets.

## Reading the reports

The runner prints a JSON report on completion. Add `--save` to keep a copy in a new directory under the system temp folder. The runner prints the file path to stderr. Read `k6ExitCode`, the per-metric threshold verdicts, the named check counts and `redirectSinkRequests`. Exit 0 means all thresholds passed. Exit 99 means k6 crossed a threshold. A startup or preflight error stops the run separately.

| Recorded Windows run                                            | Semantic checks passed | k6 exit |
| --------------------------------------------------------------- | ---------------------: | ------: |
| Healthy smoke                                                   |                  22/22 |       0 |
| Healthy stress                                                  |                352/352 |       0 |
| Invalid smoke                                                   |                  16/22 |      99 |
| Healthy smoke at 0.01 ms                                        |                  22/22 |      99 |

The invalid fixture admits the workload, then returns HTTP 200 with RBAC down, adds a shared-cache directive to the private API response, and redirects the Web bridge to an instrumented local sink. Each defect failed twice. The sink recorded zero GETs. In the tight-budget run only the latency threshold failed.

The surface expectations come from the adjacent edge draft's listener contract. All captured timings and responses belong to one synthetic process. Caddy, the application, real dependencies, multiple replicas, failover and production capacity remain unverified.
