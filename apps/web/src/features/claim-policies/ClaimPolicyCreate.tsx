'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { Sheet } from '@/components/ui/sheet';
import { loadAuthorAccess, type AuthorAccess } from './create-draft-api';
import type { DraftOwner } from './create-draft-store';
import { EMPTY_DRAFT, commandValues, type DraftValues } from './draft-command';
import { DraftForm } from './DraftForm';
import { deriveDraftView, type DraftPermission } from './draft-view';
import { CARRIER_LABEL, CATEGORY_LABEL } from './labels';
import { useCreateDraft } from './useCreateDraft';

const TITLE = 'Tạo bản nháp chính sách khiếu nại';

/** SCR-RATE-01 claim policy tab, create part (FEAT-CLP-01 Slice B2). */
export function ClaimPolicyCreate({
  owner,
  onSessionInvalid,
  onWritten,
  offerNew = true,
}: {
  /** The token AND shop the screen mounted for; null once another session replaced it. */
  owner: DraftOwner | null;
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
  const create = useCreateDraft(owner, onSessionInvalid, written);
  const { created } = create;

  useEffect(() => {
    const abort = new AbortController();
    loadAuthorAccess(owner, abort.signal).then(
      (answer) => {
        if (abort.signal.aborted) return;
        // A 401 for the stored token drops the session; the page then shows sign-in.
        if (answer.access === 'expired') onSessionInvalid(answer.correlationId);
        else setAccess(answer.access);
      },
      () => {}
    );
    return () => abort.abort();
  }, [owner, check, onSessionInvalid]);

  const start = () => {
    create.dismiss();
    setOpen(true);
  };

  // Every action and message below derives from one pure function of the store state, the
  // permission and the owner match (D22, review round 6 state audit).
  const permission: DraftPermission = !offerNew ? 'list-403' : access;
  const view = deriveDraftView({ state: create, permission, ownerMatch: create.ownerMatch, open });
  const discard = () => {
    // Only after checking the list: the held command is dropped unsent. Without the author
    // grant the sheet closes and no new form is offered.
    const stayOpen = view.openAfterDiscard;
    create.discard();
    setValues(EMPTY_DRAFT);
    if (!stayOpen) setOpen(false);
  };
  if (!view.visible) return null;
  return (
    <section aria-label="Tạo bản nháp" className="space-y-2">
      {view.entry === 'replaced' ? (
        <p data-testid="draft-session-replaced" className="text-sm text-(--text-secondary)">
          Phiên này đã được thay bằng một lần đăng nhập khác. Tải lại trang để tiếp tục.
        </p>
      ) : view.entry === 'recheck' ? (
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
      ) : view.entry === 'locked' ? (
        <div data-testid="draft-locked" className="text-sm text-(--text-secondary)">
          <p>Không thể tạo bản nháp trong phiên đăng nhập này.</p>
          {view.lockId && <CorrelationId value={view.lockId} />}
        </div>
      ) : view.entry === 'view-held' ? (
        <button type="button" className="btn-primary" onClick={() => setOpen(true)}>
          Xem bản nháp đang chờ kết quả
        </button>
      ) : view.entry === 'create' ? (
        <button type="button" className="btn-primary" onClick={start}>
          Tạo bản nháp
        </button>
      ) : null}
      {view.pending && (
        <p role="status" data-testid="draft-pending" className="text-sm text-(--status-warn-text)">
          {view.pending}
        </p>
      )}
      {view.created && created && (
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
      <Sheet open={view.sheetOpen} onOpenChange={setOpen} title={TITLE}>
        <DraftForm
          create={create}
          view={view}
          onDiscard={discard}
          values={create.command ? commandValues(create.command) : values}
          setValues={setValues}
        />
      </Sheet>
    </section>
  );
}
