# TASK-AI-280 — Biome formats the generated contracts file above 1 MiB

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-280` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 434 |
| Base | `f1d321cf9` |
| Difficulty | L1 |
| Risk | Tier B gate-config change, approved by the operator on 2026-12-11 (this one setting only). No workflow, job name, required check or formatter option changes. |
| Reuse Decision | IN_REPO: existing `biome.json` and `scripts/verify-formatting.ts`. |
| Assigned author | Claude |
| Reviewer | Codex or Claude, independent, exact head |
| Branch | `chore/1211-biome-maxsize` |
| Allowed paths | `biome.json`, this Work Item and its register row |

## Outcome

`packages/contracts/src/openapi.ts` is generated from `openapi.yaml` and is 1,048,447 bytes on main, 129 bytes under
Biome's default `files.maxSize` of 1 MiB. Any PR that adds API schema pushes it over. Biome then skips the file with
a size warning, and `scripts/verify-formatting.ts` fails closed with "biome format processed N files but listed N+1;
refusing to guess". PRs #1609, #1611 and #1612 are blocked this way. `biome.json` now sets `files.maxSize` to
4 MiB, so the generated file stays under format checking.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | With this `biome.json`, `bun scripts/verify-formatting.ts` passes on a branch whose `openapi.ts` exceeds 1 MiB. | Local run on `feat/1211-qtemap-e` (1,050,464 bytes): all 10 changed files formatted |
| AC2 | Without it, the same check fails. | Same branch, default config: "processed 8 files but listed 9" |
| AC3 | No other Biome include/ignore rule or formatter option changes; the generated file is still checked, not ignored. | `biome.json` diff (one added line) |
