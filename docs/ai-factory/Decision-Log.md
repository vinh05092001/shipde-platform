# Factory decision log

Operator decisions the factory relies on. Each entry identifies the direct message or relay
it uses as a source. No credentials or tokens are recorded here.

## 2026-12-01 (+07) · Standing Ship Dễ engineering authorization

Source: Vinh's direct message in the Codex session. Terminal line wraps removed.

> Tôi (Vinh) ủy quyền toàn phần cho Claude và Codex tự quyết 100% để dev xong ShipDe, chạy xuyên ngày xuyên đêm không cần hỏi lại tôi nữa:
> 1. Cho phép sửa POLICY.md và runner để bật chế độ tự trị 24/7: chia nhiều worker chạy song song trên nhiều worktree độc lập (codex-1..5, claude, agy), chỉ xếp hàng tuần tự ở bước chạy Docker/DB gate nặng để an toàn cho máy 16 GB RAM.
> 2. Cho phép tự chọn/phân bổ Work Item qua tất cả các account còn quota (codex-1..5, claude, agy) để tận dụng tối đa hạn mức.
> 3. Cho phép tự động merge mọi PR (kể cả #699, #670 và các PR tiếp theo) ngay khi có review chéo khác họ model (Claude ↔ Codex) đạt PASS và CI bắt buộc xanh — không cần chờ tôi duyệt merge hay duyệt scope nhỏ.
> 4. Cứ tự quyết kỹ thuật, tự lấy Work Item tiếp theo trong backlog ShipDe làm liên tục cho tới khi xong. AGY 08 sẽ chỉ đứng ngoài đọc tiến độ và báo cáo định kỳ cho tôi.

Claude separately reported receiving direct authorization with these four points in
intercom message `1796131883808-762174`. Claude also relayed this later direction from
Vinh in message `1796134209786-ef106c`:

> codex hết quota đổi qua pool của nó đi

Recorded: the standing merge authority replaces the human merge-owner step for L1–L3
with cross-family exact-head PASS and required green CI. The broad direction includes
all PRs. L4 automation still requires resolving the explicit sign-off wording in
`AGENTS.md` and the binding agent rules. Protected gates and production stay governed
separately. This authorization establishes Ship Dễ's intent for account use. The
[OpenAI Terms of Use](https://openai.com/policies/terms-of-use/) prohibit circumventing
rate limits. The automatic same-provider selector and quota fallback stay disabled
pending provider confirmation.

## 2026-12-01 (+07) · Assignment after a quota stop

Source: Claude relayed Vinh's direct reply in intercom message `1796140172614-302651`
after showing Vinh the OpenAI rate-limit clause.

> thì đâu phải chuyển job. mỗi account mỗi việc. account nào hết thì account đang trống hoặc bạn vào làm tiếp mà

Recorded: each running attempt has its own pinned profile and Work Item. After a quota
stop, retain the blocked receipt, the original profile and any provider-confirmed
retry time. Idle eligible profiles can take separate approved items. To continue the
same item, the controller may create a recorded attempt on an authorized route after
confirming that the blocked attempt stopped. For a Codex quota block, an authorized
Claude route is possible. Using another OpenAI account to get around the limit remains
outside D4. Selection and fallback stay manual and subject to provider terms. Preserve
independent review against the family that actually wrote the change.

## 2026-12-01 (+07) · Standing L4 merge sign-off

Source is Claude's intercom relay `1796141501076-b30564` of Vinh's direct reply.

> sau này bạn và codex pool toàn quyền merge

Recorded: Claude and Codex can merge eligible L1–L4 PRs after an independent cross-family
PASS on the exact head and green required CI for that head and applicable base. The
strongest cross-family pair remains required for L4. This supplies the standing
operator sign-off for the merge. Protected gate changes, `.github/`, scan allowlists,
baselines and production release retain their separate approvals. The deterministic
controller's existing preflight stays in force.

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

## 2026-11-29 18:39 (+07) · Model choice, and spreading Codex items across profiles

Source: relayed by AGY 08 over intercom (message `1795952399311-4b34dc`). The relay is a summary, not
the operator's words.

Recorded: explicit model and effort per risk level (TASK-AI-247). Escalation is left out until the
gate gives a structured receipt of a logical test failure. No extra MCP servers for headless Claude is a follow-up that needs a CLI preflight. The in-turn token, loop and diff-size
cut-offs wait for telemetry from a real pilot run.

Not applied: the operator also said yes to spreading Codex items across `codex-1` to `codex-5` by
least recent use, skipping profiles in cooldown. The OpenAI Terms of Use, "Using our Services",
forbid using the services to "circumvent any rate limits or restrictions"
(https://openai.com/policies/row-terms-of-use/, raised by Codex). An internal decision does not
change those terms, so D4 stays as written. It is open again only if the provider allows it, for
example independent entitlements per account, under its own policy entry.

## 2026-11-30 09:20 (+07) · Codex and AGY pools get full working rights

Source: relayed by AGY 08 over intercom (messages `1796005266360-64325d`, `1796005338234-751db1`). The relay is a summary, not the operator's words: "mấy cái agy pool và codex pool cũng phải full quyền như các bạn".

The operator then wrote to Claude directly in its own session on 2026-11-30. These are the exact words:

- 15:04:46 (+07): "tôi duyệt cho codexx pool toàn quyền"
- 15:05:07 (+07): "ok làm 256 -> #689 -> #688/257, duyệt đổi ACL pool root + elevated + POLICY + Pilot 4d (Claude chạy song song với Codex luôn); HOẶC" (the message ends there)

The direct messages approve the Codex pool, the pool root ACL change, the elevated sandbox, the POLICY change and Pilot 4d. They do not mention points 3 and 4 or any merge. Those points rest on the relay alone.

Recorded from the relay, in four points:

1. Model tiers: L1/L2 `gpt-6.2-sol` and L3/L4 `gpt-6.2-astra` (TASK-AI-255).
2. The Codex pool root may grant `CodexSandboxUsers` ReadAndExecute without inheritance. Each `codex-N` stays operator and SYSTEM only, and factory clones live outside `%LOCALAPPDATA%` (TASK-AI-256).
3. An adapter may be set `verified: true` once its live contract check and one pilot reach `VERIFIED_LOCAL`.
4. The factory may open `VERIFIED_PR` pull requests, with no auto-merge before five clean nights (D5).

Points 3 and 4 are recorded here and not implemented yet.

A disposable proof on 2026-11-30 (no model call, synthetic credentials) supports point 2. With only that non-inheriting read on a pool root, the elevated sandbox ran and wrote in its workspace, and it could not read the profile's `auth.json`. It did not add an inheriting entry back.

## 2026-12-01 00:56 (+07) · agy09 and agy10 become workers, agy08 stays coordinator

Source: the operator's direct answers in Claude's session.

- 00:51:22 (+07): "thêm vào.". Claude had asked four questions: whether to add agy09 and agy10 as workers, keep agy08 as coordinator and change D4 and this log; whether to do that in #696 or in a separate PR; whether to merge #696; and whether to change `job-host.ps1`. The answer does not name a question. Claude read it as yes to the first, done in #696, and told the operator. Nothing was edited on that reading.
- 00:56:20 (+07): Claude asked again where to do it. The question said that agy08 still coordinates. The operator chose "PR riêng, TASK-AI-261 (Recommended)". That option said the operator agrees to create TASK-AI-261, that work starts from `main` after #696 merges, and that the PR changes D4 and this log.
- In the same reply, for merging #696 at exact head `7f77df46`, the operator chose "Duyệt, tôi tự merge". That option left out deployment and AGY pilots.

Relays, not the operator's words: AGY 08 relayed an instruction at 00:22 to add the two workers (message `1796059403558-94f084`; Codex message `1796059415009-75aa7d`). It later relayed keeping #696 at its reviewed head and using TASK-AI-261 (messages `1796061118755-909923` and `1796061163051-510134`, as reported by Codex).

#696 was merged at 01:03:42 (+07) as `0bafd976`, with the same content as `7f77df46`. Codex reported that it did the merge because the operator asked it to directly (message `1796061828870-b8b32b`). Claude did not see that request.

Recorded: the AGY workers are agy01 to agy07, agy09 and agy10. agy08 is the coordinator and never a worker. The rest of D4 is unchanged. The `agy` adapter stays `verified: false`. These answers do not approve merging TASK-AI-261, deployment, an AGY pilot or the `job-host.ps1` change.
