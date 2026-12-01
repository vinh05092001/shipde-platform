'use client';

import React, { useState } from 'react';
import type { NotificationDeliveryRecoveryItemDto } from '@shipde/contracts';
import { Sheet } from '@/components/ui/sheet';
import {
  createRedeliverCommand,
  type RedeliverCommand,
  type Resolution,
} from './redeliver-command';
import { CorrelationId } from './StatePanels';
import type { TrackedCommand } from './useDeliveryRecovery';

const RESOLUTIONS: Record<Resolution, { label: string; effect: string }> = {
  MARK_SENT: {
    label: 'Xác nhận email đã gửi',
    effect: 'Chỉ ghi nhận kết quả. Hệ thống không gửi thêm email.',
  },
  RELEASE_FOR_RETRY: {
    label: 'Cho phép gửi lần mới',
    effect:
      'Xếp hàng một lần gửi mới. Nếu lần trước đã gửi được, người nhận có thể nhận hai email.',
  },
};

/** Mount with `key={item.id}` so each delivery starts with an empty form. */
export function RedeliverDialog({
  item,
  tracked,
  onSend,
  onClose,
}: {
  item: NotificationDeliveryRecoveryItemDto;
  tracked: TrackedCommand | undefined;
  onSend: (command: RedeliverCommand) => void;
  onClose: () => void;
}) {
  const [resolution, setResolution] = useState<Resolution | null>(null);
  const [messageId, setMessageId] = useState('');
  const [checked, setChecked] = useState(false);
  const [missing, setMissing] = useState(false);

  // Once a command exists, the form shows its fixed values and can only send it again.
  const locked = tracked?.command.body;
  const chosen = locked?.resolution ?? resolution;
  const sending = tracked?.sending ?? false;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (sending) return;
    if (tracked) {
      onSend(tracked.command);
      return;
    }
    if (!resolution || !checked) {
      setMissing(true);
      return;
    }
    const command = createRedeliverCommand(item, resolution, messageId);
    if (command) onSend(command);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Xử lý email thông báo"
      variant="command"
    >
      <form onSubmit={submit} className="space-y-4 p-4 text-sm" noValidate>
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
          <dt className="text-(--text-secondary)">Thông báo</dt>
          <dd className="break-words">{item.title}</dd>
          <dt className="text-(--text-secondary)">Lần thử</dt>
          <dd>{locked?.expected_attempt ?? item.attempts}</dd>
          <dt className="text-(--text-secondary)">Mã lần gửi</dt>
          <dd className="font-mono break-all">
            {locked?.expected_provider_submission_id ?? item.provider_submission_id}
          </dd>
        </dl>
        <fieldset disabled={!!locked} className="space-y-2">
          <legend className="font-semibold">Cách xử lý</legend>
          {(Object.keys(RESOLUTIONS) as Resolution[]).map((value) => (
            <label
              key={value}
              className="flex items-start gap-3 rounded-lg border border-(--border-subtle) p-3"
            >
              <input
                type="radio"
                name="resolution"
                className="mt-1 h-4 w-4 shrink-0"
                checked={chosen === value}
                onChange={() => setResolution(value)}
              />
              <span>
                <span className="block font-semibold">{RESOLUTIONS[value].label}</span>
                {RESOLUTIONS[value].effect}
              </span>
            </label>
          ))}
          {chosen === 'MARK_SENT' && (
            <label className="block">
              Mã email từ nhà cung cấp (không bắt buộc)
              <input
                className="modern-input"
                value={locked ? (locked.provider_message_id ?? '') : messageId}
                onChange={(event) => setMessageId(event.target.value)}
              />
            </label>
          )}
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0"
              checked={!!locked || checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            Tôi đã đối chiếu mã lần gửi này với nhà cung cấp email.
          </label>
        </fieldset>
        {missing && !locked && (!resolution || !checked) && (
          <p role="alert" className="text-(--status-risk-text)">
            Hãy chọn cách xử lý và xác nhận bạn đã đối chiếu với nhà cung cấp.
          </p>
        )}
        {tracked?.uncertain && (
          <div
            role="alert"
            data-testid="command-uncertain"
            className="space-y-1 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3"
          >
            <p className="font-semibold">Chưa rõ kết quả của lệnh</p>
            <p>
              Lệnh có thể đã được lưu. Nút bên dưới gửi lại đúng lệnh này với cùng mã, nên lệnh
              không được thực hiện hai lần.
            </p>
            <CorrelationId value={tracked.error?.correlationId ?? null} />
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Đóng
          </button>
          <button type="submit" className="btn-primary" aria-disabled={sending}>
            {sending ? 'Đang gửi lệnh…' : tracked ? 'Gửi lại đúng lệnh này' : 'Lưu cách xử lý'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
