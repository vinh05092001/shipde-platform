# Ship Dễ — `DESIGN.md`

> **Authority:** Subordinate to `docs/product-spec/docs/03-ux/DESIGN-SYSTEM-UX-RULES.md` and screen specifications under `docs/product-spec/docs/`. Locks the visual and interaction contract so B2B logistics operational UI stays task-first and free of generic AI-slop patterns.

## 1. Brand identity & core tokens (`apps/web/src/app/globals.css`)

- **Theme:** High-density B2B logistics operations — **Navy frame + Energy Orange + Teal on a warm grey canvas**, the look of the sign-in panel carried into the console (owner-approved mockup, 10/12, FEAT-COM-13). Optimized for fast scanning and keyboard-first workflows.
- **Single brand accent:** `--primary: #c23807` (`hover: #a8300a`, `subtle: #fff5f0`, `border: #fdddd0`). Reserve for the one primary CTA per page, links, focus ring and active state. Bright orange `--brand-500: #ef6a34` is for accents only: the active navigation bar, the logo tile and today's chart bar.
- **Secondary hue:** teal `--teal-700: #0f766e` (`--teal-50: #e8f5f3`) for information and "đang vận chuyển". `--status-info-*` maps onto it. No purple, blue or indigo.
- **Warm grey canvas and white cards:** `--bg-app: #f3f1ed`, `--bg-card: #fff` with `--border-card: #e4dfd8` and `--shadow-card`, `--bg-stripe: #faf9f7` table stripes, `--border-strong: #d5d1cb`.
- **Navy sidebar (`--sidebar-*`):** background `#0e1a2b`, hover `#16263b`, active item `#22364f` with white semibold text and a 3px `#ef6a34` bar on its left edge, item text `#c4cfdd`, group labels `#8495ab` 11px/600 uppercase. The logo tile is brand-500. Count badges are red (`--sidebar-badge-bg`, white text). Focus rings on navy use `--sidebar-focus` (brand-400, at least 5.5:1). The mobile drawer uses the same panel.
- **Top bar and page header:** a white 56px top bar with the breadcrumb (muted trail, current page in ink) and a round teal avatar. Every page header is a 40px brand-50 icon tile, the title, one line of description and at most one primary button.
- **KPI cards:** white cards with a 4px tone stripe on the left (`ok`, `warn`, `risk`, `info`, `brand`, neutral grey when zero). A risk figure is red.
- **Ink Navy typography:** `--text-primary: #0c1421`, `--text-secondary: #3b4352`, `--text-muted: #566174` (minimum WCAG 2.1 AA contrast on canvas and card).
- **Semantic status colors (3 hues + info + neutral):** Green (`#166534`), Amber (`#91400a`), Red (`#a61b26`), Teal info (`#0f766e`) — always paired with explicit Vietnamese label or icon, never color alone.
- **Typography & numeric precision:**
  - **Be Vietnam Pro** (`--font-sans`, weights 400/500/600/700, `latin` + `vietnamese` subsets), self-hosted with `next/font` in `apps/web/src/app/layout.tsx`. Page title 24/700, card title 16/600, body 14/400, captions 13/400, minimum `14px` body, touch target `>= 40px` (44px on touch).
  - **Mandatory `tabular-nums`** for all VND (`BigInt`), freight fee, weight, and rate columns; **`JetBrains Mono`** (`--font-mono`) for waybill numbers, reconciliation IDs, and API error codes.

## 2. Anti-AI-Slop operational UI rules

1. **Start from a real end-to-end operational task** (e.g., _xử lý lô vận đơn lỗi_, _đối soát lệch COD_, _tạo khiếu nại có bằng chứng_) using domain-accurate Vietnamese copy — never generic SaaS boilerplate.
2. **Every element must serve an action or clarify state.** Prohibited decorative noise unless explicitly specified:
   - No purple/indigo gradients, glowing blobs, or decorative glassmorphism.
   - No nested cards-inside-cards (separate regions with `1px` hairlines, 8px spacing rhythm, typography hierarchy, and data-dense tables).
   - No emoji as navigation/bullet icons, no filler greetings (_"Chào mừng quay lại"_), no decorative micro-labels.
3. **Complete UI states per screen spec:** Every screen/table must handle `loading` (skeleton), `empty` (clear next action), `error` (what happened, whether data changed, next step), `data`, and `forbidden` / `partial` when specified.
4. **Icons instead of extra words (owner rule, 10/12):** every sidebar destination has a lucide icon, and every page header has its icon tile (`PageHeader` falls back to the page's navigation icon). Table cells and card lines wrap to **two lines at most** at desktop width; the rest of the text goes in a tooltip (`title`, `.clamp-2`). Icon-only controls always carry an `aria-label` and a matching tooltip.
5. **Destructive or external carrier actions:** Always require a confirmation dialog stating exact scope (carrier, account, order, impact) and never emit a fake success toast before a real committed outcome.

## 3. UI verification before merge

1. **5-line Design Plan before JSX:** State the primary task, table/filter layout, reused `globals.css` tokens, and required UI states.
2. **Visual & automated checks:**
   - Optional polish pass with `Impeccable` (distill excess borders/badges, verify contrast).
   - Mandatory automated gates: `bun run --cwd apps/web test:a11y` (`axe-core` WCAG 2.1 A/AA) and `Lighthouse CI`.
   - Real **Playwright screenshots** on desktop and mobile with long Vietnamese strings, empty state, and error state, plus keyboard navigation / visible focus check.
3. **Evaluate UX by task completion:** Measure steps, completion reliability, and error recovery — not visual polish alone.

## 4. What is machine-enforced today

- **Enforced:** axe-core accessibility runs in CI (`test:a11y`). The stubbed carrier catalog suite fails on console errors, page errors, unexpected requests and undeclared HTTP 4xx/5xx (`apps/web/e2e/carrier-catalog.interactions.spec.ts`).
- **Not yet enforced:** token use and screenshots. At `66d54a1b` there are 141 Tailwind arbitrary hex classes and 160 hex literals in `apps/web/src/**/*.tsx` (`docs/ai-factory/performance-baseline.json`). A change must not add to them, but no rule blocks it yet. Screenshot baselines must come from the real build in a pinned Linux browser image.
