# Factory decision log

Operator decisions the factory relies on. Quotes are verbatim as relayed; the relay message id
is the source. No credentials or tokens are recorded here.

## 2026-11-29 06:25 (+07) · Codex account pool

Source: relayed by AGY 08 over intercom (message `1795908350050-d66871`).

> thì agy pool làm sao thì codex làm y vậy

Recorded: model the five Codex profiles `.codex-1` to `.codex-5` on the agy pool, with identity
and evidence kept per profile and per run. Not yet configured; waits for the operator's OAuth
login and a preflight per profile. This does not by itself establish that switching profiles
when a limit is reached is permitted by the provider; the runner stops as `BLOCKED_QUOTA`.

## 2026-11-29 08:34 (+07) · Rebuild the harness

Source: relayed by AGY 08 over intercom (message `1795916143620-c9e567`).

> vậy bây giờ xoá hết và làm lại . những gì chúng rta đã bàn chúng ta đã tìm hiểu . ứng dụng nó vào . theo dozi thẩt kỹ perfomanxe

Recorded: build the Mini AI Factory on `feat/mini-ai-factory-v1` from `66d54a1b`, measure the old
harness first, and remove it in its own commit. Work stays on local commits; merging the gate
and `.github/` changes still needs the operator's explicit confirmation of those items.

## Open, waiting for the operator

1. Sign `POLICY.md` (enables auto-merge for L1/L2 only after pilot evidence).
2. Remove `stdio: 'ignore'` from `scripts/ai/prepush-check.mjs`? It is a deliberate secret-safety
   choice (lines 121–122), so changing it is a security-policy decision.
3. Required-check ruleset on `main` binding the `Factory protected paths` check to the PR head.
4. Shorten `AGENTS.md`.
