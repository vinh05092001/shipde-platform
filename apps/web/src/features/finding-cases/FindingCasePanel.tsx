'use client';

import React from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { ScopedEvidenceList } from '../return-evidence/ScopedEvidenceList';
import { CASE_STATE_LABEL, TONE, type Tone } from './case-labels';
import { canOpen, openUnsettled, type PanelState } from './case-panel-state';
import { CASE_SECTIONS } from './case-sections';
import type { CaseOutcome } from './finding-case-api';
import { useFindingCase } from './useFindingCase';

/** The notice of an open outcome (D13). Server text is never shown, only the lookup code. */
function openNotice(open: CaseOutcome): [string, Tone, string, string] | null {
  switch (open.kind) {
    case 'case':
      return open.created
        ? [
            'created',
            'ok',
            'Đã mở hồ sơ',
            'Hồ sơ mở ở trạng thái Nghi ngờ với số tiền của phát hiện.',
          ]
        : [
            'existing',
            'ok',
            'Phát hiện này đã có hồ sơ',
            'Đây là hồ sơ đã mở trước đó. Mỗi phát hiện chỉ có một hồ sơ, nên không có hồ sơ mới nào được tạo.',
          ];
    case 'not-found':
      return [
        'open-not-found',
        'risk',
        'Tài khoản này không mở được hồ sơ cho phát hiện này (404)',
        'Phát hiện nằm ngoài chi nhánh hoặc kho bạn được giao để ghi, hoặc không còn tồn tại. Không có gì được ghi.',
      ];
    case 'rejected':
      return [
        'open-rejected',
        'risk',
        'Yêu cầu mở hồ sơ không hợp lệ (400)',
        'Không có gì được ghi. Tải lại trang rồi thử lại.',
      ];
    case 'conflict':
    case 'unknown':
      return [
        'open-unknown',
        'warn',
        'Chưa rõ kết quả mở hồ sơ',
        'Hồ sơ có thể đã được mở. Thử lại là an toàn: mỗi phát hiện chỉ có một hồ sơ, nên không tạo hồ sơ thứ hai.',
      ];
    default:
      return null;
  }
}

function OpenNotice({ open }: { open: CaseOutcome | null }) {
  const notice = open && openNotice(open);
  if (!open || !notice) return null;
  const [id, tone, title, detail] = notice;
  return (
    <div
      role={tone === 'ok' ? 'status' : 'alert'}
      data-testid={`case-${id}`}
      className={`space-y-1 rounded-lg border p-3 ${TONE[tone]}`}
    >
      <p className="font-semibold">{title}</p>
      <p>{detail}</p>
      <CorrelationId value={open.correlationId} />
    </div>
  );
}

function Notice({
  testId,
  title,
  detail,
  read,
}: {
  testId: string;
  title: string;
  detail: string;
  read: CaseOutcome;
}) {
  return (
    <section role="alert" data-testid={testId} className="modern-card space-y-2 p-6">
      <h2 className="font-semibold">{title}</h2>
      <p className="text-sm text-(--text-secondary)">{detail}</p>
      <CorrelationId value={read.correlationId} />
    </section>
  );
}

function EmptyState({ state, onOpen }: { state: PanelState; onOpen: () => void }) {
  return (
    <section data-testid="case-empty" className="modern-card space-y-3 p-5 text-sm">
      <h2 className="text-lg font-semibold">Phát hiện này chưa có hồ sơ</h2>
      <p className="text-(--text-secondary)">
        Mở hồ sơ để theo dõi khoản tiền này ở một nơi. Mỗi phát hiện chỉ có một hồ sơ; mở lại sẽ trả
        về đúng hồ sơ đó.
      </p>
      {state.opening && (
        <p role="status" className="text-(--status-warn-text)">
          Đang mở hồ sơ…
        </p>
      )}
      <OpenNotice open={state.open} />
      {(canOpen(state) || state.opening) && (
        <button
          type="button"
          className="btn-primary"
          aria-disabled={state.opening}
          onClick={() => !state.opening && onOpen()}
        >
          {state.opening ? 'Đang mở…' : openUnsettled(state) ? 'Thử lại' : 'Mở hồ sơ'}
        </button>
      )}
    </section>
  );
}

/** SCR-CASE-01 case panel of one finding (FEAT-CAS-01 Slice B): every state, read and open. */
export function FindingCasePanel({
  token,
  findingId,
  onSessionInvalid,
}: {
  token: string;
  findingId: string;
  onSessionInvalid: (correlationId: string) => void;
}) {
  const { logout } = useAuth();
  const {
    state,
    read: reload,
    open,
    recordMoney,
  } = useFindingCase(token, findingId, onSessionInvalid);
  const { read } = state;
  if (read === null) return <LoadingPanel label="Đang tải hồ sơ của phát hiện…" />;
  switch (read.kind) {
    case 'forbidden':
      return (
        <ForbiddenPanel
          message="Cần quyền xem xét kết quả kiểm toán đối soát của cửa hàng này."
          correlationId={read.correlationId}
          links={[{ href: '/', label: 'Về trang chính' }]}
        />
      );
    case 'not-found':
      return (
        <Notice
          testId="case-not-found"
          title="Không tìm thấy phát hiện (404)"
          detail="Phát hiện không tồn tại hoặc nằm ngoài chi nhánh, kho bạn được giao."
          read={read}
        />
      );
    case 'replaced':
      return (
        <Notice
          testId="case-replaced"
          title="Phiên đăng nhập đã được thay bằng một lần đăng nhập khác"
          detail="Tải lại trang để tiếp tục với phiên hiện tại. Kết quả của yêu cầu trước không được hiển thị."
          read={read}
        />
      );
    case 'session':
      return null; // The screen signs out and shows sign-in with this lookup code (D11).
    case 'not-opened':
      return (
        <div className="space-y-4">
          <EmptyState state={state} onOpen={open} />
          {state.open?.kind !== 'not-found' && (
            <ScopedEvidenceList
              entityType="DISCREPANCY"
              entityId={findingId}
              token={token}
              logout={logout}
            />
          )}
        </div>
      );
    case 'case':
      break;
    default:
      return (
        <ErrorPanel
          title="Không tải được hồ sơ"
          error={{
            message:
              'Hệ thống chưa trả lời được hoặc trả lời không đúng định dạng. Thử lại sau ít phút.',
            correlationId: read.correlationId,
          }}
          onRetry={reload}
        />
      );
  }
  const findingCase = read.findingCase;
  if (!findingCase) return null;
  return (
    <div className="space-y-4 text-sm" data-testid="case-ready">
      <OpenNotice open={state.open} />
      <section className="modern-card flex flex-wrap items-center gap-3 p-5">
        <h2 className="text-lg font-semibold">Hồ sơ</h2>
        <span data-testid="case-state" className="rounded-full border px-3 py-1 font-medium">
          {CASE_STATE_LABEL[findingCase.status]}
        </span>
        <CorrelationId value={read.correlationId} />
      </section>
      {CASE_SECTIONS.map(({ id, title, Body }) => (
        <section
          key={id}
          aria-labelledby={`case-section-${id}`}
          className="modern-card space-y-3 p-5"
        >
          <h3 id={`case-section-${id}`} className="font-semibold">
            {title}
          </h3>
          <Body findingCase={findingCase} actions={{ recordMoney }} />
        </section>
      ))}
      <ScopedEvidenceList
        entityType="DISCREPANCY"
        entityId={findingCase.finding_id}
        token={token}
        logout={logout}
      />
    </div>
  );
}
