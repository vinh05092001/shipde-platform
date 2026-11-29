# TASK-AI-247 — Ask each factory writer for an explicit model and effort

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-247` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 364 |
| Base | `723b7d9f` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-247-factory-budget-guards` |
| Allowed paths | `tools/factory/` (runner, model choice, Work Item validation and schema, adapters, tests), the `test:factory` list in `package.json`, `POLICY.md` (model choice), `docs/ai-factory/Decision-Log.md`, this Work Item and its register row |

## Outcome

The runner passed no model to the writer CLI, so Codex used whatever default each profile's
config held and telemetry could not say what was asked for. Each round now asks for the model
and effort that `tools/factory/model-tiers.json` sets for the item's risk level, and records
them. Escalation to the next step happens only when the Work Item asks for it, and only after a
confirmed RED.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Every writer round passes the risk level's model and effort as CLI flags (`-m` and `-c model_reasoning_effort=` for Codex, `--model` and `--effort` for Claude) and records `requestedModel` and `requestedEffort`. | `model-choice.test.mjs`; runner test on the exact writer argv and telemetry. |
| AC2 | Without `writer.escalate`, every round uses the first step. With it, a round moves one step up only after a confirmed RED, meaning catalog checks that ran and failed (`VERIFY_FAILED`, `VERIFY_COUNTS`). A timeout, writer error, quota stop or scope failure does not climb. L3 and L4 must use the adapter's top step on every round, and a missing ladder blocks the item before any launch. | Runner ladder test, including a failing writer with `escalate`; `model-choice.test.mjs`. |

## Limits

- The model ids come from the installed CLIs on 2026-11-29. Listing a model does not prove the
  account can call it. Both adapters stay `verified: false` until a pilot run.
- Spreading Codex items across `codex-1` to `codex-5` is not in this item. It is held because the
  OpenAI Terms of Use forbid circumventing rate limits (see the Decision-Log, 2026-11-29 18:39).
- Starting headless Claude with no MCP servers (`--strict-mcp-config`) is left for a follow-up with an argv test and a real CLI preflight; `--help` alone does not show the flag works.
- No in-turn token, loop or diff-size cut-offs. They wait for telemetry from a real pilot run.
