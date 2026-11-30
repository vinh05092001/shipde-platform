# TASK-AI-256 — Let the Codex pool run under the elevated Windows sandbox

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-256` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 372 |
| Base | `28827f58` |
| Difficulty | L4 |
| Risk | Security: the pool root check accepts one more ACL entry. Explicit human sign-off is needed before merge. |
| Reuse Decision | IN_REPO: `makePrivateDir` in `tools/factory/logs.mjs` still checks each profile |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-256-codex-pool-unlock` |
| Allowed paths | `tools/factory/codex-pool-acl.mjs` and its test, `tools/factory/codex-profiles.mjs`, `tools/factory/adapters.json`, `package.json` (the `test:factory` list), `POLICY.md`, `docs/ai-factory/Decision-Log.md`, this Work Item and its register row |

## Outcome

Codex's elevated Windows sandbox needs its group, `CodexSandboxUsers`, to read the pool root. The
profile check on `8ba70ac7` refuses any entry beyond the operator and SYSTEM, so no pool profile can
run with that entry present. The check now accepts that one entry on the root, and only as
ReadAndExecute without inheritance. Every `codex-N` directory keeps the strict rule. The Codex
adapter asks for the elevated sandbox. The operator's approval is quoted in the Decision Log.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The root passes with the operator and SYSTEM only, or with the sandbox group's non-inheriting ReadAndExecute added. Inheritance, more rights, Deny, inherited or foreign entries, another owner, an unprotected ACL or an unreadable ACL fail closed. | `codex-pool-acl.test.mjs`, run by `test:factory`. |
| AC2 | A failed root check refuses the profile before the profile is looked at. Each profile still needs the operator and SYSTEM only. | `codex-pool-acl.test.mjs`; the profile tests in `runner.test.mjs` and `adapters/contract.test.mjs`. |
| AC3 | The Codex adapter passes `-c windows.sandbox=elevated`. | `adapters.json`. |

## WHERE (key files and lines)

- `tools/factory/codex-pool-acl.mjs:28` reads the root ACL by SID.
- `tools/factory/codex-pool-acl.mjs:70` judges it; `:99` first requires a real directory.
- `tools/factory/codex-profiles.mjs:12` checks the root, then the profile.
- `tools/factory/adapters.json:35` passes the sandbox setting.

## Verification commands

```sh
node --test tools/factory/codex-pool-acl.test.mjs
npm run test:factory
node tools/ai-brain/validate-work-item.js --wi TASK-AI-256 --file docs/product-spec/work-items/TASK-AI-256.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
node --test tools/factory/codex-pool-acl.test.mjs
```

The code was written before this RED was measured, so RED is a comparison with the base, not a
test-first run. A scratch copy of `tools/factory` from `8ba70ac7` was given only the new ACL module
and its test:

- AC2 is RED there: 3 of 4 tests pass. "a profile is refused when the pool root fails, before the
  profile is looked at" fails with `ERR_ASSERTION`: the reason is `ENOENT`, not
  `only read the pool root`. The other three tests exercise the new module alone, so they pass there.
- AC1, read-only on the operator's live pool, with no model call: the base `checkCodexProfile`
  refuses all five profiles with `foreign or inherited entries remain`. This branch accepts all five.
- AC3: test not applicable: it is one adapter argument. No live Codex run has used it yet.

## Limits

The check reads the ACL and never changes it. The pool works only on Windows: on other systems the
root check fails closed. Both adapters stay `verified: false`. This item does not implement
Decision Log points 3 and 4, or the clone location in point 2. It does not merge anything.
