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

1. ~~Sign `POLICY.md`~~ — approved 10:17, D1–D12.
2. ~~`stdio: 'ignore'` in `scripts/ai/prepush-check.mjs`~~ — kept (D2).
3. Required-check ruleset on `main` for `Factory protected paths` — approved (D1); to be set on
   GitHub once the check has run there.
4. Shorten `AGENTS.md` — still open.

## 2026-11-29 10:17 (+07) · Master Plan approved, D1–D12

Source: relayed by AGY 08 over intercom (message `1795922275151-faa3ce`).

> bắt đầu nhớ rheo dõi dhi tiết từng việc

Recorded: the operator approved the Master Plan and decisions D1–D12 as proposed. They are
written out in `POLICY.md`. D1 allows pushing this branch and opening its PR; merging still
needs fully green GitHub CI.
