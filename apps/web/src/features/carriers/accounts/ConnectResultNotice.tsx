import { CircleCheck } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';
import type { TestOutcome } from '../connection-test/api';
import {
  connectResultText,
  readConnectResult,
  type ConnectReceipt,
  type TokenReceipt,
} from './connect-result';
import { TechnicalReference } from './TechnicalReference';

type Done = Extract<TestOutcome, { kind: 'done' }>;
type State = 'pending' | 'unreadable' | 'expired' | 'forbidden' | Done;

function ConnectSuccessNotice({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-sm text-(--status-ok-text)">
      <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 space-y-1 break-words">{children}</div>
    </div>
  );
}

export function ConnectResultNotice(props: {
  receipt: ConnectReceipt;
  supportShopId?: string;
  token: string | null;
  onSettled: () => void;
  onForbidden?: () => void;
  onSignIn: () => void;
}) {
  if (props.receipt.method === 'ghn-otp') {
    return (
      <div data-testid="accounts-notice">
        <div role="status" data-testid="connect-result">
          <ConnectSuccessNotice>
            <p className="font-semibold">Đã kết nối GHN</p>
            <p>Tài khoản “{props.receipt.alias}”. Kết nối này chỉ để theo dõi.</p>
            <p>
              Để gỡ liên kết, chủ cửa hàng xoá nhân viên Ship Dễ trong trang quản lý nhân viên của
              GHN.
            </p>
          </ConnectSuccessNotice>
        </div>
      </div>
    );
  }
  return <TokenConnectResultNotice {...props} receipt={props.receipt} />;
}

function TokenConnectResultNotice({
  receipt,
  token,
  onSettled,
  onForbidden,
  onSignIn,
  supportShopId,
}: {
  supportShopId?: string;
  receipt: TokenReceipt;
  token: string | null;
  onSettled: () => void;
  onForbidden?: () => void;
  onSignIn: () => void;
}) {
  const [state, setState] = useState<State>('pending');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (left: number) => {
      const result = await readConnectResult(token, receipt, abort.signal, supportShopId);
      if (abort.signal.aborted) return;
      if (result === 'forbidden' || result === 'not-found') {
        setState('forbidden');
        if (result === 'forbidden') onForbidden?.();
        return;
      }
      if (result === 'expired') return setState(result);
      if (typeof result !== 'string' && result.kind === 'done') {
        setState(result);
        onSettled();
        return;
      }
      if (left <= 1) return setState('unreadable');
      timer = setTimeout(() => void poll(left - 1), 2000);
    };
    void poll(12);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [receipt, token, attempt, onSettled, onForbidden, supportShopId]);
  const done = typeof state !== 'string' ? state : null;
  const confirmed =
    done?.status === 'SUCCEEDED' && done.result.capabilities.includes('AUTHENTICATE');
  const message = done
    ? `“${receipt.alias}”: ${connectResultText(done, receipt)}`
    : state === 'pending'
      ? `Đã ghi nhận yêu cầu kết nối "${receipt.alias}". Tài khoản đang chờ kiểm tra kết nối và chưa được xác minh.`
      : state === 'expired'
        ? 'Yêu cầu đã được ghi nhận. Đăng nhập lại để xem trạng thái tài khoản.'
        : state === 'forbidden'
          ? 'Yêu cầu đã được ghi nhận, nhưng chưa xem được kết quả. Hãy xem danh sách tài khoản trước khi kết nối lại.'
          : 'Yêu cầu đã được ghi nhận, nhưng chưa có kết quả kiểm tra. Bạn có thể tải lại kết quả mà không gửi lại token.';

  return (
    <div className="space-y-1 text-sm" data-testid="accounts-notice">
      <div role="status" data-testid="connect-result">
        {confirmed ? <ConnectSuccessNotice>{message}</ConnectSuccessNotice> : <p>{message}</p>}
      </div>
      {done && <TechnicalReference id={done.correlationId} />}
      {state === 'expired' && (
        <Link href="/" className="btn-secondary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      )}
      {state === 'unreadable' && (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setState('pending');
            setAttempt((value) => value + 1);
          }}
        >
          Tải lại kết quả
        </button>
      )}
    </div>
  );
}
