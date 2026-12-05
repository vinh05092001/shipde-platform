import Link from 'next/link';
import React from 'react';
import type { PlanAction, RecoveryPlan } from './api';
import {
  ACCOUNT_ACTION_LABEL,
  ACTION_LABEL,
  CARRIER_LABEL,
  FIELD_LABEL,
  OUTCOME_LABEL,
  REASON_LABEL,
} from './labels';

/** Actions only a host screen can carry out (the draft editor, SCR-QUOTE-01 options, …). */
export type HostAction = 'EDIT_INPUT' | 'CHECK_OPTIONS' | 'KEEP_DRAFT' | 'MANUAL_CARRIER';
export type HostActions = Partial<Record<HostAction, () => void>>;

/**
 * Where an action goes when no host screen handles it (D9.2). MANUAL_CARRIER has no link: the
 * FEAT-CAR-09 manual checklist screen is not on main yet, so it is an instruction.
 */
const LINK: Partial<Record<PlanAction, string>> = {
  CONNECT_CARRIER: '/settings/carriers',
  FIX_CONNECTION: '/settings/carriers',
  KEEP_DRAFT: '/?view=shipments',
};
/** Said instead of a button when no host screen can do it here; never a fake action. */
function guide(action: PlanAction, plan: RecoveryPlan): string | undefined {
  if (action === 'EDIT_INPUT')
    return plan.input_issues.length > 0
      ? 'Bổ sung các thông tin còn thiếu trên đơn hàng rồi bấm "Kiểm tra lại"; bản nháp và dữ liệu đã nhập được giữ nguyên.'
      : 'Sửa địa chỉ hoặc kiện hàng theo lý do hãng nêu ở trên rồi bấm "Kiểm tra lại"; bản nháp và dữ liệu đã nhập được giữ nguyên.';
  if (action === 'CHECK_OPTIONS')
    return 'Có hãng kiểm tra được tuyến này: lấy báo giá trên màn hình lựa chọn vận chuyển.';
  if (action !== 'MANUAL_CARRIER') return undefined;
  const carriers = [
    ...new Set(
      plan.accounts
        .filter((a) => a.actions.includes('MANUAL_CARRIER'))
        .map((a) => CARRIER_LABEL[a.carrier_code])
    ),
  ];
  const portal = carriers.length > 0 ? `cổng của hãng (${carriers.join(', ')})` : 'cổng của hãng';
  return `Gửi thủ công: đăng nhập ${portal} bằng tài khoản của shop và tạo vận đơn với thông tin của bản nháp này. Bản nháp vẫn được giữ nguyên.`;
}

function ActionItem(props: {
  action: PlanAction;
  plan: RecoveryPlan;
  host: HostActions;
  pending: boolean;
  onRetry: () => void;
}) {
  const { action, plan, host, pending, onRetry } = props;
  const label = ACTION_LABEL[action];
  const handler = action === 'RETRY' ? onRetry : host[action as HostAction];
  if (handler)
    return (
      <button
        type="button"
        className={action === 'RETRY' ? 'btn-primary' : 'btn-secondary'}
        disabled={pending}
        data-testid={`recovery-action-${action}`}
        onClick={handler}
      >
        {action === 'RETRY' && pending ? 'Đang kiểm tra lại…' : label}
      </button>
    );
  const href = LINK[action];
  if (href)
    return (
      <Link className="btn-secondary" href={href} data-testid={`recovery-action-${action}`}>
        {label}
      </Link>
    );
  return (
    <p className="text-sm text-[var(--text-secondary)]" data-testid={`recovery-guide-${action}`}>
      {guide(action, plan)}
    </p>
  );
}

/** One recovery plan: the reasons first, then the actions in the API's fixed order. */
export function RecoveryPlanView(props: {
  plan: RecoveryPlan;
  host: HostActions;
  pending: boolean;
  onRetry: () => void;
}) {
  const { plan, host, pending, onRetry } = props;
  return (
    <div className="space-y-4" data-testid="recovery-plan">
      <p className={plan.no_option ? 'badge-warn' : 'badge-ok'} data-testid="recovery-summary">
        {plan.no_option
          ? 'Chưa có lựa chọn vận chuyển cho bản nháp này'
          : 'Có hãng kiểm tra được tuyến cho bản nháp này'}
      </p>
      <p className="text-sm text-[var(--text-secondary)]" data-testid="recovery-draft-kept">
        Bản nháp đã được lưu (phiên bản <span className="tabular-nums">{plan.draft_version}</span>
        ). Không có dữ liệu nào bị mất khi chọn cách xử lý bên dưới.
      </p>
      {plan.input_issues.length > 0 && (
        <section aria-labelledby="recovery-input" className="space-y-1">
          <h3 id="recovery-input" className="text-sm font-semibold">
            Thiếu thông tin
          </h3>
          <ul className="list-disc pl-5 text-sm" data-testid="recovery-issues">
            {plan.input_issues.map((issue) => (
              <li key={issue.field}>{FIELD_LABEL[issue.field]}: chưa có</li>
            ))}
          </ul>
          {!plan.editable && (
            <p className="text-sm text-[var(--text-muted)]" data-testid="recovery-read-only">
              Bạn chỉ có quyền xem đơn này nên không sửa được; nhờ người phụ trách đơn bổ sung.
            </p>
          )}
        </section>
      )}
      <section aria-labelledby="recovery-accounts" className="space-y-1">
        <h3 id="recovery-accounts" className="text-sm font-semibold">
          Tài khoản hãng vận chuyển
        </h3>
        {plan.accounts.length === 0 ? (
          <p className="text-sm" data-testid="recovery-no-carrier">
            Chưa kết nối hãng: bạn chưa có tài khoản hãng nào dùng được cho kho gửi này.
          </p>
        ) : (
          <table className="modern-table" data-testid="recovery-accounts">
            <thead>
              <tr>
                <th scope="col">Hãng</th>
                <th scope="col">Tình trạng</th>
                <th scope="col">Lý do và cách xử lý</th>
              </tr>
            </thead>
            <tbody>
              {plan.accounts.map((account) => (
                <tr key={account.account_id}>
                  <td>
                    <span className="font-medium">{CARRIER_LABEL[account.carrier_code]}</span>
                    <span className="block font-mono text-xs text-[var(--text-muted)]">
                      {account.account_id}
                    </span>
                  </td>
                  <td>
                    <span className={OUTCOME_LABEL[account.outcome].badge}>
                      {OUTCOME_LABEL[account.outcome].label}
                    </span>
                  </td>
                  <td className="text-sm">
                    {account.reason ? REASON_LABEL[account.reason] : 'Sẵn sàng kiểm tra qua API.'}
                    {account.actions.length > 0 && (
                      <span className="block text-[var(--text-muted)]">
                        Cách xử lý: {account.actions.map((a) => ACCOUNT_ACTION_LABEL[a]).join(', ')}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section aria-labelledby="recovery-actions" className="space-y-2">
        <h3 id="recovery-actions" className="text-sm font-semibold">
          Cách xử lý
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {plan.actions.map((action) => (
            <ActionItem
              key={action}
              action={action}
              plan={plan}
              host={host}
              pending={pending}
              onRetry={onRetry}
            />
          ))}
          {!plan.actions.includes('RETRY') && (
            // Reading the plan again is always safe: after an edit elsewhere, it re-checks here.
            <button
              type="button"
              className="btn-secondary"
              disabled={pending}
              data-testid="recovery-recheck"
              onClick={onRetry}
            >
              {pending ? 'Đang kiểm tra lại…' : 'Kiểm tra lại'}
            </button>
          )}
        </div>
        {plan.actions.includes('MANUAL_CARRIER') && (
          <p className="text-xs text-[var(--text-muted)]">
            Cách gửi thủ công theo năng lực hãng đã kiểm chứng ngày{' '}
            <span className="tabular-nums">
              {plan.evidence_date.split('-').reverse().join('/')}
            </span>
            .
          </p>
        )}
      </section>
    </div>
  );
}
