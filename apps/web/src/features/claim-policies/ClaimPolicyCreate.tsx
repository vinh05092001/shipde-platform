'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { Sheet } from '@/components/ui/sheet';
import { loadAuthorAccess, type AuthorAccess } from './create-draft-api';
import { EMPTY_DRAFT, commandValues, type DraftValues } from './draft-command';
import { DraftForm } from './DraftForm';
import { CARRIER_LABEL, CATEGORY_LABEL } from './labels';
import { useCreateDraft } from './useCreateDraft';

const TITLE = 'Tạo bản nháp chính sách khiếu nại';

/** SCR-RATE-01 claim policy tab, create part (FEAT-CLP-01 Slice B2). */
export function ClaimPolicyCreate({
  token,
  onSessionInvalid,
  onWritten,
  offerNew = true,
}: {
  token: string;
  onSessionInvalid: (correlationId: string) => void;
  /** Re-reads the list after a create, a conflict or an unknown outcome. */
  onWritten: () => void;
  /** False while the list is forbidden: only a held command, its outcome and retry stay. */
  offerNew?: boolean;
}) {
  const [access, setAccess] = useState<AuthorAccess | 'checking'>('checking');
  const [check, setCheck] = useState(0);
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<DraftValues>(EMPTY_DRAFT);
  const written = useCallback(
    (made: boolean) => {
      // A confirmed draft closes the form and starts the next one empty.
      if (made) {
        setOpen(false);
        setValues(EMPTY_DRAFT);
      }
      onWritten();
    },
    [onWritten]
  );
  const create = useCreateDraft(token, onSessionInvalid, written);
  const { created } = create;

  useEffect(() => {
    const abort = new AbortController();
    loadAuthorAccess(token, abort.signal).then(
      (answer) => {
        if (abort.signal.aborted) return;
        // A 401 for the stored token drops the session; the page then shows sign-in.
        if (answer.access === 'expired') onSessionInvalid(answer.correlationId);
        else setAccess(answer.access);
      },
      () => {}
    );
    return () => abort.abort();
  }, [token, check, onSessionInvalid]);

  const start = () => {
    create.dismiss();
    setOpen(true);
  };

  // A held or sending command stays on screen whatever the permission check or the list says
  // (D22): its outcome may be unknown and only a retry or the user's discard ends it.
  const held = create.command !== null || create.sending;
  const offer = held || (offerNew && access !== 'checking' && access !== 'denied');
  if (!offer && !open && !created) return null;
  return (
    <section aria-label="Tạo bản nháp" className="space-y-2">
      {!offer ? null : access === 'replaced' ? (
        <p data-testid="draft-session-replaced" className="text-sm text-(--text-secondary)">
          Phiên này đã được thay bằng một lần đăng nhập khác. Tải lại trang để tiếp tục.
        </p>
      ) : access === 'unknown' && !held ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-(--text-secondary)">
          <p>Chưa kiểm tra được quyền tạo bản nháp.</p>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setAccess('checking');
              setCheck((n) => n + 1);
            }}
          >
            Kiểm tra lại quyền
          </button>
        </div>
      ) : create.locked && !open && !held ? (
        <div data-testid="draft-locked" className="text-sm text-(--text-secondary)">
          <p>Không thể tạo bản nháp trong phiên đăng nhập này.</p>
          <CorrelationId value={create.locked.correlationId} />
        </div>
      ) : (
        <button type="button" className="btn-primary" onClick={start}>
          {create.command ? 'Xem bản nháp đang chờ kết quả' : 'Tạo bản nháp'}
        </button>
      )}
      {create.uncertain && !open && (
        <p role="status" data-testid="draft-pending" className="text-sm text-(--status-warn-text)">
          Bản nháp đã gửi chưa xác nhận được kết quả và có thể đã được tạo. Mở bản nháp đang chờ để
          thử lại hoặc bỏ qua.
        </p>
      )}
      {created && !open && (
        <div
          role="status"
          data-testid="draft-created"
          className="rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-sm text-(--status-ok-text)"
        >
          <p>
            Đã tạo bản nháp phiên bản {created.policy.version} cho{' '}
            {CARRIER_LABEL[created.policy.carrier_code]} ·{' '}
            {CATEGORY_LABEL[created.policy.claim_category]}. Bản nháp cần được duyệt trước khi dùng
            để tính hạn.
          </p>
          <CorrelationId value={created.correlationId} />
        </div>
      )}
      <Sheet open={open} onOpenChange={setOpen} title={TITLE}>
        <DraftForm
          create={create}
          values={create.command ? commandValues(create.command) : values}
          setValues={setValues}
        />
      </Sheet>
    </section>
  );
}
