'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { NotificationDeliveryRecoveryItemDto } from '@shipde/contracts';
import { EmptyState } from '@/components/ui/OperationalComponents';
import { useAuth } from '@/context/AuthContext';
import { DeliveryRow } from './DeliveryRow';
import type { RecoveryState } from './notifications-api';
import { RecoveryOutcome, STATE_LABELS } from './RecoveryOutcome';
import { RedeliverDialog } from './RedeliverDialog';
import {
  CENTER_PATH,
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
  SignInPanel,
} from './StatePanels';
import { useDeliveryRecovery, type TrackedCommand } from './useDeliveryRecovery';

/** A committed delivery leaves the list, so an uncertain command must stay reachable from here. */
function UncertainCommands({
  entries,
  onOpen,
}: {
  entries: TrackedCommand[];
  onOpen: (item: NotificationDeliveryRecoveryItemDto) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <section
      data-testid="uncertain-commands"
      aria-labelledby="uncertain-title"
      className="space-y-2 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm"
    >
      <h2 id="uncertain-title" className="font-semibold">
        Lệnh chưa rõ kết quả
      </h2>
      <ul className="space-y-2">
        {entries.map(({ command }) => (
          <li key={command.item.id} className="flex flex-wrap items-center gap-2">
            <span id={`uncertain-${command.item.id}`} className="break-words">
              {command.item.title}
            </span>
            <button
              type="button"
              className="btn-secondary"
              aria-describedby={`uncertain-${command.item.id}`}
              onClick={() => onOpen(command.item)}
            >
              Xem lệnh
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecoveryContent({ token, onSignIn }: { token: string; onSignIn: () => void }) {
  const recovery = useDeliveryRecovery(token);
  const { current, denied, tracked, outcome } = recovery;
  const [selected, setSelected] = useState<NotificationDeliveryRecoveryItemDto | null>(null);
  const result = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // "Tải thêm" disappears after the last page. If it still had focus, that focus is lost
  // with it, so it moves to the list. Focus the user moved elsewhere stays where it is.
  const pagingFocus = useRef(false);
  const nextCursor = current?.nextCursor;
  useEffect(() => {
    if (!pagingFocus.current || recovery.loadingMore) return;
    pagingFocus.current = false;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!nextCursor && lost) list.current?.focus();
  }, [recovery.loadingMore, nextCursor]);

  // A settled command closes its dialog, and its row may be gone, so focus goes to the result.
  const [seenOutcome, setSeenOutcome] = useState(outcome);
  if (outcome !== seenOutcome) {
    setSeenOutcome(outcome);
    if (outcome && outcome.command.item.id === selected?.id) setSelected(null);
  }
  useEffect(() => {
    if (outcome) result.current?.focus();
  }, [outcome]);

  const uncertain = Object.values(tracked).filter((entry) => entry.uncertain);
  if (denied) {
    return (
      <div className="space-y-4">
        {uncertain.length > 0 && (
          <p
            role="status"
            data-testid="uncertain-while-denied"
            className="rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm"
          >
            Có {uncertain.length} lệnh chưa rõ kết quả. Lỗi truy cập này không cho biết lệnh đã được
            lưu hay chưa. Hãy kiểm tra lại danh sách khi bạn có quyền.
          </p>
        )}
        {denied.kind === 'unauthenticated' ? (
          <SignInPanel onSignIn={onSignIn} />
        ) : (
          <ForbiddenPanel
            message="Chỉ chủ shop được khôi phục email thông báo."
            correlationId={denied.correlationId}
            links={[{ href: CENTER_PATH, label: 'Về trang Thông báo' }]}
            onRetry={recovery.refresh}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4" aria-busy={recovery.refreshing}>
      <div ref={result} tabIndex={-1}>
        {outcome && <RecoveryOutcome outcome={outcome} />}
      </div>
      <UncertainCommands entries={uncertain} onOpen={setSelected} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          Trạng thái
          <select
            className="modern-input"
            value={recovery.state}
            onChange={(event) => recovery.setState(event.target.value as RecoveryState)}
          >
            <option value="">Tất cả</option>
            <option value="UNKNOWN">{STATE_LABELS.UNKNOWN}</option>
            <option value="DEAD_LETTER">{STATE_LABELS.DEAD_LETTER}</option>
          </select>
        </label>
        <button
          type="button"
          className="btn-secondary"
          aria-disabled={recovery.refreshing}
          onClick={recovery.refresh}
        >
          {recovery.refreshing ? 'Đang tải…' : 'Tải lại danh sách'}
        </button>
      </div>
      {!current ? (
        <LoadingPanel label="Đang tải email cần xử lý" />
      ) : current.error ? (
        <ErrorPanel
          title="Không tải được danh sách email"
          error={current.error}
          busy={recovery.refreshing}
          onRetry={recovery.refresh}
        />
      ) : current.items.length === 0 ? (
        <EmptyState
          title="Không có email nào cần xử lý"
          description={
            recovery.state
              ? 'Không có email ở trạng thái đã chọn.'
              : 'Không có email nào chưa rõ kết quả hoặc đã dừng gửi.'
          }
        />
      ) : (
        <>
          {current.timezone === null && (
            <p
              role="status"
              data-testid="profile-partial"
              className="rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm"
            >
              Chưa tải được múi giờ của bạn, nên giờ được hiển thị theo UTC.
            </p>
          )}
          <ul ref={list} tabIndex={-1} className="space-y-3" aria-label="Email cần xử lý">
            {current.items.map((item) => (
              <DeliveryRow
                key={item.id}
                item={item}
                timezone={current.timezone}
                hasCommand={item.id in tracked}
                onOpen={() => setSelected(item)}
              />
            ))}
          </ul>
          {recovery.moreError && (
            <div role="alert" className="text-sm text-(--status-risk-text)">
              <p>Không tải thêm được. {recovery.moreError.message}</p>
              <CorrelationId value={recovery.moreError.correlationId} />
            </div>
          )}
          {current.nextCursor && (
            <button
              type="button"
              className="btn-secondary"
              aria-disabled={recovery.loadingMore}
              onClick={() => {
                pagingFocus.current = true;
                void recovery.loadMore();
              }}
            >
              {recovery.loadingMore ? 'Đang tải…' : 'Tải thêm'}
            </button>
          )}
        </>
      )}
      {selected && (
        <RedeliverDialog
          key={selected.id}
          item={selected}
          tracked={tracked[selected.id]}
          onSend={(command) => void recovery.send(command)}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

export function DeliveryRecovery() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return <LoadingPanel label="Đang kiểm tra phiên đăng nhập" />;
  if (!token) return <SignInPanel />;
  return <RecoveryContent key={token} token={token} onSignIn={logout} />;
}
