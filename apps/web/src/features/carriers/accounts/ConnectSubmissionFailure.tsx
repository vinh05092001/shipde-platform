import Link from 'next/link';
import type { Failure } from './api';
import { failureText } from './form';
import { TechnicalReference } from './TechnicalReference';

export function ConnectSubmissionFailure({
  failure,
  onSignIn,
}: {
  failure: Failure & { afterUnknown: boolean };
  onSignIn: () => void;
}) {
  return (
    <div
      role="alert"
      className="space-y-1 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm"
    >
      <p className="text-(--status-risk-text)">{failureText(failure.kind, failure.afterUnknown)}</p>
      {failure.kind === 'invalid' && failure.other && (
        <p className="text-(--status-risk-text)">
          Yêu cầu có dữ liệu không hợp lệ ngoài các trường trên.
        </p>
      )}
      <TechnicalReference key={failure.correlationId} id={failure.correlationId} />
      {(failure.kind === 'expired' || failure.kind === 'mfa_required') && (
        <Link href="/" className="btn-secondary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      )}
    </div>
  );
}
