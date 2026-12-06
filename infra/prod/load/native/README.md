# Phase 4 Windows loopback replica proof

The coordinator uses this harness to test two built Ship Dễ APIs and two built Next web replicas behind the Caddy topology in PR #1224. The harness uses the coordinator-selected app commit and build.

| Evidence         | Exact source                                                                                                                 | Scope                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Caddy fixture    | PR #1224 candidate `31bfa053ae56b0a8377b17d885acec94b4e64043`, Caddyfile Git blob `d83146aa7ea026c259557c702c09ce3c11233b77` | Synthetic upstreams and Caddy policy                                                                                                           |
| k6 fixture       | PR #1229 merged at `c61d3a13a75b4b3fc770e8a3fb9822fcd3289d51`, `GOAL-PRODUCTION-READINESS-3`                                 | Bounded requests to fixture responders with a fixture marker                                                                                   |
| Actual-app proof | This runner, selected app SHA, API entrypoint SHA-256 and Next `BUILD_ID`                                                    | Real dependency readiness, replica distribution, API A failover and bounded loopback request measurements when the coordinator completes a run |

The roadmap names `/healthz` and `/readyz`. This proof uses the implemented private `/health/ready` and verifies that the public edge route denies it. The report applies only to the native loopback run. Approved staging requires separate authorization and evidence for its deployed environment, ingress, TLS, CDN, traffic and operating capacity. Worker claims and recovery drills have separate acceptance criteria. [Merged k6 fixture](../README.md)

## Coordinator inputs

- Use Windows Python 3.12+, native Caddy 2.11.9, native k6 2.3.0, Bun, a Node version supported by the selected Next build, PostgreSQL 16+ with the bundled `btree_gist` extension available, MinIO with its matching `mc`, and native Redis with its matching client. The example names the Redis 7.4.2 MSYS2 executable confirmed by `--version` in the coordinator's session. Runtime evidence requires an owned listener and authenticated `PONG`.
- Select an existing, trusted, dedicated built checkout outside the harness worktree. It must contain installed workspace dependencies, generated Prisma client and local Windows schema engine, `apps/api/dist/main.js`, and a production Next build with `apps/web/.next/BUILD_ID` and `static`. Keep that checkout idle during the proof. Next may write its runtime cache there. Use the full Git SHA from which those artifacts were built. The runner verifies checkout HEAD and tracked cleanliness before starting any service. Artifact provenance remains the coordinator's responsibility.
- Use a private, existing fixed-drive scratch parent outside the harness worktree and built checkout. Pick a fresh run ID and nine distinct, unused TCP ports. Supply the Caddyfile from the exact blob above, with LF or CRLF line endings. Supply a local absolute path for each executable. Keep the selected workspace and scratch parent private to the coordinator while the proof runs.
- Run in the coordinator's offline test lane. All harness endpoints are numeric loopback. `api.test` and `console.test` travel only in HTTP Host headers. The child environment excludes inherited credentials, proxy variables and load settings. There is no browser in the workload. The host's network policy stays under coordinator control.

Copy [manifest.example.json](manifest.example.json) to the coordinator scratch parent and fill in the paths, commit and free ports. The example SHA identifies the authoring base and is a placeholder for the coordinator's selected built SHA.

```powershell
python -B infra/prod/load/native/run.py --manifest C:/ShipDeScratch/runs/phase4a01.json --dry-run
python -B infra/prod/load/native/run.py --manifest C:/ShipDeScratch/runs/phase4a01.json --execute
```

Dry-run is the default. It validates input shape, fixed-drive paths, artifact presence, the pinned Caddyfile blob and the port plan. It starts no child processes, opens no sockets and creates no files. `--execute` adds live listener checks and the Git provenance check, provisions scratch dependencies, migrates and seeds one synthetic tenant, order and active session, and then starts the app replicas. It uses the supplied build artifacts. Raw child output is drained into bounded memory. The JSON lines report startup status, stdout and stderr byte counts, recognized startup markers, exit codes, PID and listener ownership, and API readiness dependencies. Generated passwords and the bearer are passed through the restricted environment or disposable scratch configuration. Keep any retained scratch private after a cleanup error.

### Optional coordinator PostgreSQL at 56453

The default creates an owned SCRAM PostgreSQL cluster. To explicitly borrow the coordinator-owned scratch server, set `ports.pg` to `56453`, omit `tools.initdb` and add this manifest field with the actual postmaster PID and data path.

```json
"borrow_pg": {
  "pid": 12345,
  "data_dir": "C:/ShipDeScratch/existing-pgdata"
}
```

Provision a new empty database named `shipde_lb_<run_id>` and give its dedicated `shipde_lb_*` login role ownership of that database. Supply `SHIPDE_LB_PG_USER` and `SHIPDE_LB_PG_PASSWORD` in the coordinator's process environment through its existing secret mechanism. The runner checks the loopback listener, PID, executable, postmaster metadata and database identity before migration. It migrates and seeds that database. The coordinator retains the borrowed database and server for disposal under their own scratch procedure. The runner never starts, stops, or deletes the borrowed server, data directory or database.

## What earns a pass

1. The OS reports four loopback listeners owned by the four app processes. Both APIs return HTTP 200 with `service=api`, `status=ok` and database, Redis, storage and RBAC all `up`. Both web replicas serve the real `/forgot-password` page. The scratch preload restricts the listen call before either app opens its socket.
2. Caddy adapts the exact tracked config. The scratch JSON adds upstream attribution to its three proxy handlers. The edge denies direct readiness. Through the same edge listener, 32 order-list GETs and 32 page GETs each return expected content and `Cache-Control: no-store` with no shared-cache override. At least one successful response must be attributed to each owned API and web replica. The order check matches both the seeded UUID and its synthetic code.
3. The runner stops only the API A Job Object. Eight authenticated GETs must succeed through API B. It starts API A again, requires full dependency readiness, waits for Caddy's health-check interval and uses 32 more GETs to confirm both replicas have returned to service. Failover and recovery timing includes the probe and sample windows.
4. Native k6 uses a fixed smoke profile of 1 VU × 2 rounds or stress of 4 VUs × 8 rounds. Each round sends two GETs, for 4 or 64 k6 requests. The harness records counts, p95, request rate, error rate and the k6 exit code. Both clients forbid redirects and use a one-second request budget. k6 has a 30-second scenario bound and the runner gives the process 45 seconds.
5. Cleanup stops only process trees launched by this run. Each process is assigned to its kill-on-close Windows Job Object before it can execute. The runner checks the owned listeners have closed and validates the scratch ownership marker and tree before removing the run directory. Failure or an incomplete cleanup yields exit 1. A successful dry-run yields exit 0 with a plan record and no live proof result.

The standalone offline checks use `python -B infra/prod/load/native/test_offline.py`. They exercise refusals and evidence predicates without starting a topology.
