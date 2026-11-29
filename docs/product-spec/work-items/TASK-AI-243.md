# TASK-AI-243 — Detect new Tailwind debt and fractional VND writes

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-243` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 360 |
| Base | `fa72b09fb568fb41f0ad65efed4b66b83f9a2d51` |
| Assigned author | Codex |
| Reviewer | AGY 08, independent, exact head |
| Branch | `feat/task-ai-243-factory-style-money` |
| Allowed paths | `tools/factory/style-*`, `package.json`, `apps/web/playwright.visual.config.ts`, `apps/web/e2e-visual/`, this Work Item and its register row |

## Outcome

Make new literal Tailwind debt and detectable fractional VND writes fail a standalone check. Prepare a Carrier Catalog screenshot test on the built web app.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Existing Tailwind entries are matched by file, value and count. New arbitrary utilities or hex colors fail. | Unit tests and a temporary source probe with exit 1, followed by exit 0 on the clean tree. |
| AC2 | Flag fractional literals, parseFloat and unrounded division in scoped VND assignments. | Unit tests and a source probe. |
| AC3 | The visual config discovers the Carrier Catalog test with a pinned viewport, locale and timezone. | Playwright lists one test. |

## Limits

Run the guard with `pnpm lint:style-money`. The money check covers local syntax. Required CI integration and a verified Linux image baseline need a separate change.
