# TASK-AI-253 — Stage independently reviewed Factory candidates locally

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-253` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 373 |
| Base | `b23060bd5059c6bca1c1dc5d2d73b153a456ce16` (TASK-AI-250) |
| Assigned author | Codex |
| Reviewer | Claude or AGY 08, independent, exact head |
| Branch | `feat/task-ai-253-staged-runner` |
| Allowed paths | Factory runner and runner tests, reviewer, staged publisher, report and report tests, this Work Item and its register row |

## Outcome

An L1 item can opt into review through its reviewer selection and the runner's trusted
programmatic staging configuration. The independent reviewer receives the exact patch,
original acceptance criteria, and gate and reproduction receipts. A passing review
allows Factory to create the item ref in a private local bare repository.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Review runs after the candidate meets the local gate. The reviewer input has the exact base and head, patch, original ACs and verification receipts. | Windows runner fixture inspects the actual reviewer input and checks the verification receipt. |
| AC2 | Staging requires the independently identified reviewer to PASS that head. Missing stop evidence leaves both claims held. Local staging keeps `published: false`. | Runner fixtures exercise PASS, changes required, same issuer, unknown upstream model and unproven stop. Standalone publisher tests exercise same-family rejection and ref reconciliation. |
| AC3 | The morning report groups local success separately and totals every recorded round of the checkpoint attempt. An incomplete token field appears as `UNKNOWN`. | Report fixtures cover multiple rounds, another attempt, local staging and unknown usage. |

## Limits

The runner CLI has no live reviewer transport. Callers enabling staging supply a trusted
transport with observed model and stop evidence. This slice creates local refs only.
GitHub branch and PR publication, live reviewer preflight, and automated recovery after an
unproven reviewer stop are outside its scope.
