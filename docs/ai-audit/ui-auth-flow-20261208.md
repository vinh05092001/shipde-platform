# UI review: sign-in journey (08/12/2026)

Scope: login (password and OTP), MFA challenge, recovery code and enrolment notice, forgot and reset
password, register, invite accept, onboarding, and the first page after sign-in for each role.
Owner: FEAT-AUTH-03. Only UI and copy changed. Auth, MFA, OTP and API contracts are unchanged.

Method: local preview API with seeded accounts, own web server, Playwright screenshots at 1440 and
390 px before and after (`shipde-ops/shots/1208-wave/auth-flow/{before,after}`). MFA screens used
stubbed API answers because MFA is disabled in the local preview build.

## First page per role (after sign-in)

| Role | Before | After |
| --- | --- | --- |
| PLATFORM_ADMIN | `/`: empty nav and "Bạn không có quyền tải điều hướng (403)" | `/admin` → `/admin/shops`, shop list usable |
| OWNER | `/` console with sample-data dashboard | `/dashboard`, live role overview |
| OPS_CSKH | `/` console | `/dashboard` |
| WAREHOUSE | `/` returns tab | `/dashboard` (returns and exceptions tiles) |
| ACCOUNTANT | `/` console | `/dashboard` |

The redirect runs once per sign-in. Later visits to `/` keep the console.
Platform Admin's shell navigation still answers 403 on `/api/v1/roles`. The shell fix belongs to the
Platform Admin navigation slice (`AppShell.tsx`, not changed here).

## Findings and fixes

| ID | Sev | Screen | Finding | Fix |
| --- | --- | --- | --- | --- |
| A1 | P0 | Landing | Platform Admin landed on a 403 navigation with no usable page | Send to `/admin` after sign-in and on `/` |
| A2 | P1 | Landing | Shop roles landed on a dashboard of sample numbers | Send to `/dashboard` (live data, role scope) |
| A3 | P1 | Login | Wrong password showed raw server text, password kept | Says how to recover, clears and focuses password |
| A4 | P1 | MFA | Long explainer panels, Title Case buttons, errors not tied to the input | Short labels, hint as tooltip, `aria-describedby`, focus on error |
| A5 | P2 | Login, OTP | H1 "Đăng Nhập Ship Dễ" plus a subtitle on every step | H1 per step (≤3 words), no subtitle |
| A6 | P2 | All auth | Steps swap with no motion | 200 ms ease-out fade per step, reduced motion respected |
| F1 | P1 | Forgot | Amber "please enter" error shown before typing; submit disabled while invalid | Validate on submit, field error says the format, focus input |
| F2 | P2 | Forgot | Success had icon, title, line and a second banner | One status line plus "Quay lại đăng nhập" |
| R1 | P1 | Register | Four labels not linked to inputs; errors in 11 px with no association | `htmlFor`/`id`, `aria-invalid`, `aria-describedby`, 12 px errors |
| R2 | P2 | Register | "Rate Limit" jargon, fake terms links, nested card on verify step | Plain copy, bold terms, flat verify step |
| R3 | P2 | Register | Two "back to login" links and a security footer | One footer link "Đăng nhập" |
| P1 | P2 | Reset | Subtitle under H1; "Lỗi" title; errors without a next step | Subtitle removed; each error names the next action |
| I1 | P1 | Invite | Blue off-brand theme, "Ship Dễ Platform" header, no H1 | Brand header, primary buttons, H1 per state |
| I2 | P2 | Invite | Role shown with internal code "(OPS_CSKH)", colon labels, long rules | Role name only, short labels, compact rule list |

## Copy rules applied

- H1 at most 3 words: "Đăng nhập", "Nhận mã OTP", "Xác thực 2 lớp", "Đăng ký cửa hàng", "Quên mật khẩu".
- Buttons are verb + object: "Gửi mã", "Xác nhận mã", "Tạo cửa hàng", "Gửi liên kết", "Kích hoạt tài khoản".
- Each error states the fix ("Nhập đủ 6 chữ số…", "Bấm Gửi lại mã…", "Liên hệ chủ cửa hàng…").
- The forgot-password success keeps the same text for every account (no account discovery).

## Not changed (follow-up)

- Onboarding (`/onboarding`, `OnboardingFlow`): heavy copy, step cards repeat prerequisites in
  amber blocks and a second breadcrumb. P2, belongs to FEAT-ONB-01; too large for this slice.
- Platform Admin shell navigation 403 (see above).
- The left brand panel and its motion scene are left untouched for the 3D scene slice.

## Verification

- Unit: `bun run test` 237 files passed, including `landing.test.ts`.
- Playwright stubbed: login form 2/2, reset password interactions 3/3.
- Playwright on a local dev server: invite accept a11y 4/4, terminal MFA 6/6, reset a11y 2/4.
  The two reset a11y failures also fail on the base in dev mode (React Strict Mode verifies twice).
- Typecheck (`tsgo`), Biome and Oxlint on touched files passed.
