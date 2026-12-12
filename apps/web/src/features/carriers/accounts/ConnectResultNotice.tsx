import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { TestOutcome } from '../connection-test/api';
import { connectResultText, readConnectResult, type ConnectReceipt } from './connect-result';
import { TechnicalReference } from './TechnicalReference';

type Done = Extract<TestOutcome, { kind: 'done' }>;
type State = 'pending' | 'unreadable' | 'expired' | 'forbidden' | Done;

export function ConnectResultNotice({
  receipt,
  token,
  onSettled,
  onForbidden,
  onSignIn,
  supportShopId,
}: {
  supportShopId?: string;
  receipt: ConnectReceipt;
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

  return (
    <div className="space-y-1 text-sm" data-testid="accounts-notice">
      <p role="status" data-testid="connect-result">
        {done
          ? `“${receipt.alias}”: ${connectResultText(done, receipt)}`
          : state === 'pending'
            ? `Đã ghi nhận yêu cầu kết nối "${receipt.alias}". Tài khoản đang chờ kiểm tra kết nối và chưa được xác minh.`
            : state === 'expired'
              ? 'Yêu cầu đã được ghi nhận. Đăng nhập lại để xem trạng thái tài khoản.'
              : state === 'forbidden'
                ? 'Yêu cầu đã được ghi nhận, nhưng chưa xem được kết quả. Hãy xem danh sách tài khoản trước khi kết nối lại.'
                : 'Yêu cầu đã được ghi nhận, nhưng chưa có kết quả kiểm tra. Bạn có thể tải lại kết quả mà không gửi lại token.'}
      </p>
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
