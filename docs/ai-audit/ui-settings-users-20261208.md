# UI wave 2026-12-08: settings and staff (slice settings-users)

Branch `fix/feat-usr-settings-ui-wave`, base `origin/main` 6c0786f09. Work Items: FEAT-USR-02 (staff list), FEAT-RBAC-01 (roles and matrix) and FEAT-ORG-01 (shop profile).

## Layout

- New `app/settings/layout.tsx`, also used by `/support/*` and `/sessions`. It renders `SettingsFrame`.
  - Desktop (≥1024 px): a left sub-menu with the groups Nhân sự & Phân quyền, Cấu hình, Hỗ trợ and Cá nhân. It is built from `ShellTargets`, so the server grants decide what appears. The content sits on the right.
  - Mobile: a "‹ Cài đặt" link goes to `/settings`, a new section list. The roles page and the shell already linked there, and it used to return 404.
  - The top line shows the current shop and the signed-in role.
  - Content fades in over 200 ms with ease-out, and the fade is skipped under prefers-reduced-motion. Opacity only: a transform would re-anchor the fixed dialogs inside.
- The duplicate shell tab row is hidden on these routes with a CSS `:has()` rule in globals.css. AppShell.tsx and navigation.ts are not touched because open PRs change them.

## Screens

| Screen | Change |
| --- | --- |
| /settings/shop | Fixes CLS 0.139 → 0 (skeleton from first paint, same size as the content). A 403 is a dedicated one-line state. Back links and the onboarding link are gone. |
| /settings/users | H1 "Nhân viên". Export and "Mời nhân viên" share the header row. One-line forbidden state. Three placeholder tabs removed (stores, hard-coded matrix, fake devices) along with the local-only "Thêm chi nhánh" form. |
| /settings/roles | H1 "Vai trò" with an icon-only refresh. New read-only permission matrix. One-line empty and read-only states. Dialogs keep focus. |
| /sessions | H1 "Phiên đăng nhập" with no intro paragraph. The revoke-all confirm keeps focus. |
| /support, /support/new, /support/[id] | Nested `<main>` removed (the shell already has one). The pages now use the shared settings layout. |
| /settings/notifications | Intro paragraph removed. |

## Permission matrix

`components/settings/RolePermissionMatrix.tsx`: rows are grouped by `category`, and each role has a column. The role header row, the group rows and the permission column are sticky. Each checkbox is labelled "<role>: <permission>" and is read-only. The permission description is in the row tooltip. The scroll region is focusable to satisfy axe. Editing still goes through the role dialog, so the API is unchanged.

## Dialog focus

The existing `features/carriers/catalog/useDialogFocus` hook is reused. It traps Tab, closes on Escape and returns focus to the opener. It now covers the role view, form and delete dialogs, the user suspend, activate and deactivate dialogs, and session revoke-all.

## Evidence

- Screenshots: `shipde-ops/shots/1208-wave/settings-users/after-<role>-<route>-<width>.png` for the owner, accountant and ops accounts at 1440 and 390 px. The before shots are `shots/1208-baseline/<role>/`.
- In the live run, all 42 captures had no alert, no page overflow and CLS 0 (script `shipde-ops/1208-ui-settings-users-shots.mjs`).
- Tests:
  - Unit: 236 apps/web files pass.
  - Interaction specs: 54 pass, including the new matrix, dialog focus and shop 403 cases.
  - `settings-users-a11y.spec.ts`: 4 pass, including axe AA at 1440 and 390 px.
  - tsgo, oxlint and biome are clean.

## Not changed / follow-ups

- The user scope editor still offers `DEFAULT_STORES` / `AVAILABLE_WAREHOUSES` placeholders and should load branches and warehouses from the API (P1, FEAT-USR-02).
- The exported `resolveMatrixForLiveRoles` helper is kept for its unit test but no longer has a UI caller.
- The copy on /settings/security (709 lines), MFA, warehouses, branches, carriers and the other settings pages is not shortened yet. Their own back links and padding still sit inside the frame.
- The shell section-tab row should be suppressed in AppShell itself once #1316/#1319 land. The CSS `:has()` rule can then be dropped.
- Menu labels come from navigation.ts, and some are longer than 3 words (for example "Tách biệt tài khoản hãng").
- The X-Request-Id CORS issue (#1322) did not affect these screens.
