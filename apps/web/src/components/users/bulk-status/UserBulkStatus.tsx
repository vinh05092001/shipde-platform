'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Sheet } from '@/components/ui/sheet';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { isDisplayableCode, type BulkStatusError, type BulkStatusFailure } from './bulk-status-api';
import { BULK_MAX_ITEMS, REASON_MAX_LENGTH, reasonProblem } from './bulk-status-command';
import type { BulkTarget, ScopeChanges } from './bulk-status-command';
import { BulkScopePicker } from './BulkScopePicker';
import type { UserBulkStatus } from './useUserBulkStatus';

/** Our own copy per failure kind and per item code; server messages are never shown. */
const FAILURE_TEXT: Record<BulkStatusFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền thao tác hàng loạt trên người dùng (403).',
  rejected: 'Yêu cầu bị từ chối (400). Chưa có thay đổi nào, hãy kiểm tra lựa chọn và lý do.',
  conflict: 'Mã yêu cầu đã dùng cho một yêu cầu khác (409). Chưa có thay đổi nào, hãy gửi lại.',
  unavailable: 'Chưa nhận được kết quả từ máy chủ.',
};
const ITEM_TEXT: Record<string, string> = {
  UNCHANGED: 'Đã có đúng phạm vi đã chọn.',
  PRIVILEGE_ESCALATION_DENIED: 'Phạm vi cấp mới vượt quá quyền của bạn.',
  ALREADY_ACTIVE: 'Đã hoạt động từ trước, không thay đổi.',
  ITEM_NOT_FOUND: 'Không tìm thấy người dùng trong cửa hàng.',
  SCOPE_FORBIDDEN: 'Người dùng nằm ngoài phạm vi chi nhánh hoặc kho của bạn.',
  FORBIDDEN: 'Chỉ chủ cửa hàng mới thay đổi được tài khoản chủ cửa hàng.',
  INVALID_STATUS_TRANSITION: 'Trạng thái hiện tại không cho phép thao tác này.',
  SELF_SUSPENSION_PROHIBITED: 'Bạn không thể tạm dừng tài khoản của chính mình.',
  CANNOT_REMOVE_LAST_OWNER: 'Không thể tạm dừng chủ cửa hàng cuối cùng còn hoạt động.',
};
/** Own keys only: a code such as `__proto__` must not reach an inherited value. */
const itemText = (code: string) =>
  Object.hasOwn(ITEM_TEXT, code) ? ITEM_TEXT[code] : 'Không xử lý được người dùng này.';
/**
 * The users bulk contract has no separate `suspend` action: BulkActionType `deactivate` on users is
 * the suspension (status SUSPENDED, reason required, sessions revoked; see runBulkAction in
 * openapi.yaml). Permanent disabling (DISABLED) is the per-row "Vô hiệu hóa" control only.
 */
const ACTION_LABEL = {
  activate: 'Kích hoạt lại',
  deactivate: 'Tạm dừng',
  assign_scopes: 'Gán phạm vi',
} as const;
const note = 'space-y-1 rounded-lg border p-3';
const risk = `${note} border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)`;
const warn = `${note} border-(--status-warn-border) bg-(--status-warn-bg)`;

function ErrorNote({ error, testId }: { error: BulkStatusError; testId: string }) {
  return (
    <div role="alert" data-testid={testId} className={risk}>
      <p>{FAILURE_TEXT[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
    </div>
  );
}

/** Selection count and actions above the users table (AC-COM-03-15, 16, 21). */
export function UserBulkStatusBar({ bulk, users }: { bulk: UserBulkStatus; users: BulkTarget[] }) {
  // Focus return when the opener is disabled or gone after the dialog closes (AC-COM-03-22).
  const anchor = useRef<HTMLElement>(null);
  const open = !!bulk.draft;
  const wasOpen = useRef(open);
  useEffect(() => {
    const active = document.activeElement;
    const lost = !active || active === document.body || active.matches(':disabled');
    if (wasOpen.current && !open && lost) anchor.current?.focus();
    wasOpen.current = open;
  }, [open]);
  if (bulk.locked) {
    return (
      <section
        ref={anchor}
        tabIndex={-1}
        role="alert"
        data-testid="bulk-locked"
        className={`${warn} text-sm`}
      >
        <p>{FAILURE_TEXT.forbidden}</p>
        <p className="text-(--text-secondary)">Thao tác hàng loạt đã bị khóa trong phiên này.</p>
        <CorrelationId value={bulk.locked.correlationId} />
      </section>
    );
  }
  if (!bulk.allowed) return null;
  const chosen = users.filter((u) => bulk.selected.includes(u.id));
  const count = chosen.length;
  const blocked = count === 0 || count > BULK_MAX_ITEMS || bulk.frozen;
  const pending = bulk.command;
  if (!count && !pending && !bulk.csvOutcome && !bulk.csvError && !bulk.csvCommand) {
    return (
      <span
        ref={anchor}
        tabIndex={-1}
        data-testid="bulk-count"
        className="sr-only focus:not-sr-only"
      >
        Đã chọn 0 người dùng
      </span>
    );
  }
  return (
    <div
      role="toolbar"
      aria-label="Thao tác hàng loạt"
      data-testid="bulk-bar"
      className="modern-card flex flex-wrap items-center gap-2 p-3 text-sm"
    >
      <span ref={anchor} tabIndex={-1} data-testid="bulk-count" className="font-semibold">
        Đã chọn <span className="tabular-nums">{count}</span> người dùng
      </span>
      {bulk.csvOutcome && (
        <p role="status" className="basis-full">
          {bulk.csvOutcome.exported > 0
            ? `Đã tải CSV cho ${bulk.csvOutcome.exported} người.`
            : 'Không có người dùng nào được xuất.'}
          {bulk.csvOutcome.skipped > 0 && ` ${bulk.csvOutcome.skipped} người không được xuất.`}
        </p>
      )}
      {bulk.csvError && (
        <div className="basis-full space-y-2">
          <ErrorNote error={bulk.csvError} testId="bulk-export-error" />
          {bulk.csvCommand && (
            <button
              type="button"
              className="btn-secondary"
              disabled={bulk.frozen}
              onClick={bulk.retryExport}
            >
              Thử xuất lại
            </button>
          )}
        </div>
      )}
      {count > BULK_MAX_ITEMS && (
        <span className="text-(--status-risk-text)">Tối đa {BULK_MAX_ITEMS} người mỗi lần.</span>
      )}
      <div className="ml-auto flex flex-wrap gap-2">
        {pending && !bulk.draft && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => bulk.open(pending.action, [...pending.targets])}
          >
            Xem yêu cầu chưa rõ kết quả
          </button>
        )}
        <button
          type="button"
          className="btn-secondary"
          disabled={blocked || !!bulk.csvCommand}
          onClick={() => bulk.exportUsers(chosen)}
        >
          Xuất CSV đã chọn
        </button>
        {(['assign_scopes', 'activate', 'deactivate'] as const).map((action) => (
          <button
            key={action}
            type="button"
            className={action === 'deactivate' ? 'btn-danger' : 'btn-secondary'}
            disabled={
              blocked ||
              (action === 'assign_scopes' &&
                !Object.values(bulk.scopeGrants).some((scopes) => scopes.length > 0))
            }
            data-testid={`bulk-${action}`}
            onClick={() => bulk.open(action, chosen)}
          >
            {ACTION_LABEL[action]}
          </button>
        ))}
        <button type="button" className="btn-secondary" disabled={blocked} onClick={bulk.clear}>
          Bỏ chọn
        </button>
      </div>
    </div>
  );
}

function ResultView({
  bulk,
  names,
  onRetry,
}: {
  bulk: UserBulkStatus;
  names: Map<string, BulkTarget>;
  onRetry: (targets: BulkTarget[]) => void;
}) {
  const result = bulk.result!;
  const ok = result.items.length - result.failedIds.length;
  const failed = result.failedIds.length;
  const failedTargets = result.failedIds.map(
    (id) => names.get(id) ?? { id, name: 'Người dùng chưa có tên' }
  );
  return (
    <div className="space-y-3 p-4 text-sm" data-testid="bulk-result">
      <p role={failed ? 'alert' : 'status'} className={failed ? warn : note}>
        {failed && ok ? 'Một phần thất bại: ' : ''}
        <span className="tabular-nums">{ok}</span> thành công,{' '}
        <span className="tabular-nums">{failed}</span> lỗi.
      </p>
      <CorrelationId value={result.correlationId} />
      <ul className="max-h-72 divide-y divide-(--border-subtle) overflow-y-auto">
        {result.items.map((item) => (
          <li key={item.id} className="space-y-1 py-2" data-testid={`bulk-item-${item.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-words font-semibold">
                {names.get(item.id)?.name ?? 'Người dùng chưa có tên'}
              </span>
              <span className={item.ok ? 'badge-ok' : 'badge-danger'}>
                {item.ok ? 'Thành công' : 'Lỗi'}
              </span>
            </div>
            {item.code && (
              <>
                <p className="text-(--text-secondary)">{itemText(item.code)}</p>
                {isDisplayableCode(item.code) && (
                  <p className="text-meta text-(--text-muted)">
                    Mã lỗi: <code className="font-mono">{item.code}</code>
                  </p>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap justify-end gap-2">
        {failed > 0 && !bulk.locked && (
          <button type="button" className="btn-primary" onClick={() => onRetry(failedTargets)}>
            Thử lại {failed} mục lỗi
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={bulk.close}>
          Đóng
        </button>
      </div>
    </div>
  );
}

/** Confirmation, progress and per-item result (AC-COM-03-17 to 20). */
export function UserBulkStatusDialog({ bulk }: { bulk: UserBulkStatus }) {
  const [reason, setReason] = useState('');
  const [changes, setChanges] = useState<ScopeChanges>({});
  const [problem, setProblem] = useState<string | null>(null);
  const frozen = bulk.command;
  const draft = frozen ? { action: frozen.action, targets: frozen.targets } : bulk.draft;
  if (!draft) return null;
  const names = new Map(
    [...(bulk.draft?.targets ?? []), ...draft.targets].map((t) => [t.id.toLowerCase(), t])
  );
  const suspending = draft.action === 'deactivate';
  const assigning = draft.action === 'assign_scopes';
  const scopeChanges = frozen?.scopeChanges ?? changes;
  const hasScopes = Object.values(scopeChanges).some((scopes) => scopes.length > 0);
  const uncertain = !!frozen && !bulk.sending;
  const editable = !frozen && !bulk.sending && !bulk.locked;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (bulk.sending || bulk.locked) return;
    if (frozen) return bulk.retry();
    const invalid = suspending ? reasonProblem(reason) : null;
    if (invalid) {
      setProblem(
        invalid === 'empty'
          ? 'Hãy nhập lý do tạm dừng.'
          : `Lý do tối đa ${REASON_MAX_LENGTH} ký tự.`
      );
      return;
    }
    setProblem(null);
    if (assigning && !hasScopes) return;
    bulk.submit(reason, scopeChanges);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => !open && bulk.close()}
      title={`${ACTION_LABEL[draft.action]} người dùng`}
      variant="command"
    >
      {bulk.result ? (
        <ResultView
          bulk={bulk}
          names={names}
          onRetry={(targets) => {
            setChanges(bulk.lastScopeChanges ?? {});
            bulk.retryFailed(targets);
          }}
        />
      ) : (
        <form onSubmit={submit} className="space-y-4 p-4 text-sm" noValidate>
          <p>
            {ACTION_LABEL[draft.action]}{' '}
            <span className="tabular-nums">{draft.targets.length}</span> người dùng:
          </p>
          <ul className="max-h-40 list-disc overflow-y-auto pl-5" data-testid="bulk-targets">
            {draft.targets.map((target) => (
              <li key={target.id} className="break-words">
                {target.name}
              </li>
            ))}
          </ul>
          {suspending ? (
            <>
              <p className={warn} data-testid="bulk-warning">
                Người bị tạm dừng sẽ bị đăng xuất khỏi mọi phiên và không đăng nhập được cho tới khi
                được kích hoạt lại. Bạn không thể tạm dừng chính mình hoặc chủ cửa hàng cuối cùng
                còn hoạt động; các mục đó sẽ báo lỗi riêng, các mục khác vẫn được xử lý.
              </p>
              <label className="block space-y-1">
                <span className="font-semibold">Lý do tạm dừng</span>
                <input
                  className="modern-input w-full"
                  data-testid="bulk-reason"
                  disabled={!editable}
                  value={frozen ? (frozen.reason ?? '') : reason}
                  maxLength={REASON_MAX_LENGTH * 2}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            </>
          ) : assigning && bulk.token ? (
            <div className="space-y-3">
              <p>
                Phạm vi đã chọn sẽ thay thế phạm vi hiện có của từng người. Mục để trống được giữ
                nguyên.
              </p>
              {(['store_scopes', 'warehouse_scopes'] as const).map((field) => (
                <BulkScopePicker
                  key={field}
                  field={field}
                  token={bulk.token!}
                  grants={bulk.scopeGrants[field]}
                  value={scopeChanges[field] ?? []}
                  disabled={!editable}
                  onChange={(value) => setChanges((current) => ({ ...current, [field]: value }))}
                  onSignedOut={bulk.signOut}
                />
              ))}
            </div>
          ) : (
            <p className="text-(--text-secondary)">
              Chỉ người đang tạm dừng mới được kích hoạt lại.
            </p>
          )}
          {problem && editable && (
            <p role="alert" className="text-(--status-risk-text)">
              {problem}
            </p>
          )}
          {bulk.sending && (
            <p role="status" data-testid="bulk-progress" className="flex items-center gap-2">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              Đang xử lý <span className="tabular-nums">{draft.targets.length}</span> người dùng…
            </p>
          )}
          {bulk.locked && <ErrorNote error={bulk.locked} testId="bulk-error" />}
          {!bulk.locked && bulk.error && !uncertain && !bulk.sending && (
            <ErrorNote error={bulk.error} testId="bulk-error" />
          )}
          {uncertain && (
            <div role="alert" data-testid="bulk-uncertain" className={warn}>
              <p className="font-semibold">Chưa rõ yêu cầu đã được thực hiện hay chưa</p>
              <p>
                Nút bên dưới gửi lại đúng yêu cầu này với cùng mã, nên không ai bị xử lý hai lần.
              </p>
              <CorrelationId value={bulk.error?.correlationId ?? null} />
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn-secondary"
              disabled={bulk.sending}
              onClick={bulk.close}
            >
              Đóng
            </button>
            <button
              type="submit"
              className={suspending ? 'btn-danger' : 'btn-primary'}
              data-testid="bulk-submit"
              disabled={!!bulk.locked || (assigning && !frozen && !hasScopes)}
              aria-disabled={bulk.sending}
            >
              {bulk.sending
                ? 'Đang xử lý…'
                : uncertain
                  ? 'Gửi lại đúng yêu cầu này'
                  : `Xác nhận ${ACTION_LABEL[draft.action].toLowerCase()}`}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
