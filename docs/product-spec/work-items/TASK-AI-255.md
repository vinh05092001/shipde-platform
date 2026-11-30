# TASK-AI-255 — Ask for the strongest Codex model at L3 and L4, not at L1

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-255` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 371 |
| Base | `b23060bd` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-255-model-tier-order` |
| Allowed paths | `tools/factory/model-tiers.json`, `tools/factory/model-choice.test.mjs`, this Work Item and its register row |

## Outcome

TASK-AI-247 (#682) put the Codex models in the wrong order: L1 asked for `gpt-6.2-astra` and L3/L4
for `gpt-6.2-sol`. The CLI's own model list describes `gpt-6.2-sol` as "Fast, go-to model for
coding and everyday work" and `gpt-6.2-astra` as "Our most capable model for complex coding and
professional work". The operator caught it on 2026-11-30 (relayed by AGY 08). L1 and L2 now use
`gpt-6.2-sol` (low, medium), and L3, L4 and `top` use `gpt-6.2-astra` (high). Each adapter now lists
its models weakest to strongest, so the order is checked.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Codex L1 `gpt-6.2-sol` low, L2 `gpt-6.2-sol` medium, L3 and L4 and `top` `gpt-6.2-astra` high. Claude is unchanged. | `model-tiers.json`; `model-choice.test.mjs` builds the real argv. |
| AC2 | Each adapter lists `strength` weakest to strongest. `top` is the strongest, no lower risk level uses a stronger model than a higher one, and with the same model the effort never goes down. | New test; it fails with the tiers on `b23060bd`. |

## Limits

The strength order comes from the CLIs' descriptions, not from prices; prices were not verified.
Pilot Run 4 (L1) ran on `gpt-6.2-astra` because of this error.
