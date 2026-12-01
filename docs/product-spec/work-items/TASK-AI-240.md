# TASK-AI-240 — Verify Mini AI Factory writer output and record Codex token usage

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-240` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 357 |
| Dependency | TASK-AI-239 landed in PR #671 |
| Base | `8509679a36b046e597546134100fb5b137972d3a` |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `fix/task-ai-240-factory-runner-evidence` |
| Allowed paths | `tools/factory/**`, `package.json` test script, this Work Item and its register row |

## Outcome

A workspace-write Codex writer can leave a patch for the runner to validate and commit. The runner proves process stop, avoids classifying text read from the repository as quota errors, and records usage from complete Codex JSONL output.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | State isolation is verified before reconciliation, claim or launch. Stream redaction, drain and size bounds preserve usable evidence. | Windows factory ACL, log, process and adapter regression tests. |
| AC2 | Quota requires a nonzero exit and a structured error. The runner commits only validated paths after writer stop and rejects modified index, protected paths and symlinks. | Positive and negative factory tests, plus Carrier Catalog FEAT-CAR-01 Slice B replay. |
| AC3 | Complete Codex receipts report input, cached input, output and cache hit percentage. Incomplete or capped logs produce `UNKNOWN`. | Parser and live-contract fixture tests and the Codex Run 2 receipt. |

## Verification and limits

- `pnpm test:factory` and `git diff --check`.
- Isolated Carrier Catalog replay reached `VERIFIED_LOCAL` on the first pass, Playwright 17/17, with `published: false`.
- Run 2 usage was 1,482,066 input tokens including 1,426,816 cached, with 3,356 output tokens.
- The scope covers the local runner and sandboxed replay. Live adapter enablement, publication, AGY scheduler provisioning, production data and legacy cleanup are outside this Work Item.
