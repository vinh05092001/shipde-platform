# GROUP-4-LINT-FORMAT ? GOAL-AUTOCLAW-REPOS-5

Evidence inspected on 2026-10-17 against baseline `c69b59a3d71bd94376342248d331a3c9b33c2d6a`. Changes are uncommitted.
Lifecycle and mandatory fields reuse `docs/product-spec/docs/10-ai-collaboration/REPO-INTEGRATION-EVIDENCE.md`.
The JSON below is an evidence artifact, not a new lifecycle contract. Tests validate repository files,
manifest identity and fail-closed adapter behavior offline; they do not prove native tool execution or CI success.
`verifiedAt` records the UTC inspection time (2026-10-17 locally), not a scanner execution time.
No entry is EXECUTION_VERIFIED or ACCEPTED: no positive/negative native run pair and exact-SHA CI/review/merge evidence is supplied.
The spec references REPO-INTEGRATION-APPENDIX-20261013.md, absent on this baseline; it is not fabricated or copied outside scope.

## Migration inventory and parity matrix

Superseded on 2026-12-03 by TASK-AI-269 (owner-approved migration). ESLint and Prettier are removed.
Oxlint `1.96.0` (with `oxlint-tsgolint` `7.0.2009` for type-aware rules) lints; Biome `2.6.9` formats
and runs one GritQL plugin for the only enforced rule Oxlint lacks. The rule-by-rule port, the negative
fixtures and the residual formatter differences are recorded in `docs/product-spec/work-items/TASK-AI-269.md`.
Both Biome and Oxc are now installed, which supersedes this item's AC-6 by the owner's 2026-12-03 decision.

| Trigger / scope            | Existing caller / evidence                                                         | Parity                                                                         | Decision           |
| -------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ |
| scripts and workspace lint | package.json:scripts.lint; .oxlintrc.json; packages/config/oxlint.base.json        | Rule-by-rule port with negative fixtures in TASK-AI-269                        | MIGRATED to Oxlint |
| Next.js rules/plugins      | apps/web/.oxlintrc.json; tools/biome/react-no-deprecated.grit                      | Every eslint-config-next rule ported; react/no-deprecated via GritQL           | MIGRATED to Oxlint |
| formatting                 | package.json:scripts.format:check; scripts/verify-formatting.ts; biome.json        | Prettier options mirrored; residual differences listed in TASK-AI-269          | MIGRATED to Biome  |
| generated output           | scripts/verify-contracts.ts:generateOpenApiTypes calls biome format; openapi.ts    | Generated types regenerated with Biome                                         | MIGRATED to Biome  |
| CI                         | .github/workflows/current-application.yml runs pnpm lint, oxlint scripts, format   | Same steps, new tools                                                          | KEEP current gates |
| hooks                      | lefthook.yml pre-push runs pnpm ai:check (format:check, lint)                      | NOT_APPLICABLE; no lint/format hook to replace                                 | KEEP safety hooks  |
| import organization        | biome.json assist disabled                                                         | Not enabled; no import reordering                                              | No migration       |

## Contract evidence records

```json
[
  {
    "workItemId": "GOAL-AUTOCLAW-REPOS-5",
    "toolId": "oxlint",
    "repo": "oxc-project/oxc",
    "state": "WIRED",
    "evidenceRef": "package.json:devDependencies",
    "command": "lint",
    "blocked": false,
    "blockedReason": null,
    "verifiedAt": "2026-12-03T02:00:00.000Z",
    "verifiedBy": "claude",
    "versionRef": "1.96.0",
    "execution": "NOT_RUN",
    "acceptance": "PENDING",
    "baselineSha": "89fca20e2b667db8e85f23c14b2d0b3ff57b3786"
  },
  {
    "workItemId": "GOAL-AUTOCLAW-REPOS-5",
    "toolId": "biome",
    "repo": "biomejs/biome",
    "state": "WIRED",
    "evidenceRef": "package.json:devDependencies",
    "command": "format:check",
    "blocked": false,
    "blockedReason": null,
    "verifiedAt": "2026-12-03T02:00:00.000Z",
    "verifiedBy": "claude",
    "versionRef": "2.6.9",
    "execution": "NOT_RUN",
    "acceptance": "PENDING",
    "baselineSha": "89fca20e2b667db8e85f23c14b2d0b3ff57b3786"
  }
]
```

## Current runnable verification

- `node --test tools/ai-brain/test/repo-integration-groups.test.js tools/ai-brain/test/repo-integration-evidence.test.js` (consolidated from `repo-integration-group-4.test.js` in PR #655)
- `python docs/product-spec/scripts/validate_docs.py`

## Local verification ? 2026-10-17

- `node --test tools/ai-brain/test/repo-integration-group-4.test.js tools/ai-brain/test/repo-integration-evidence.test.js`: exit 0, 10 passed, 0 failed, 0 skipped.
- `python docs/product-spec/scripts/validate_docs.py`: exit 0; 191 Markdown files, 130 feature IDs, 250 delivery rows, 1210 unique identifiers.
- Scope: only this document, the group test, this item's copied spec and its single appended register row.
- Prettier checks use the existing repository formatter; CSV has no supported Prettier parser and is checked as an exact copied row.
- PR contract verification deferred to Claude after commit, as instructed on 2026-10-17.
- No commit, push, PR or merge; no final change SHA exists yet. Record native tool evidence and exact-SHA CI/review separately before any lifecycle promotion.
