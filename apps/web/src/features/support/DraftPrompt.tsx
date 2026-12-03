'use client';

import React from 'react';
import { choices, type DraftChoice } from './draft-machine';
import type { DraftOffer, DraftSnapshot } from './draft-store';

const when = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const savedTime = (iso: string) => when.format(new Date(iso));
const preview = (text: string) => {
  const points = Array.from(text);
  return points.length > 160 ? `${points.slice(0, 160).join('')}…` : text || '(trống)';
};

/** "Khôi phục bản nháp" after sign-in, or the newer draft after a 409, with a choice. */
export function DraftPrompt({
  draft,
  onChoose,
}: {
  /** The snapshot with its open offer; a button is enabled only if the machine takes its choice. */
  draft: DraftSnapshot & { offer: DraftOffer };
  onChoose: (choice: DraftChoice) => void;
}) {
  const { offer, discard, blocked } = draft;
  const recover = offer.kind === 'recover';
  const busy = discard === 'sending';
  const live = choices(draft);
  const { fields, savedAt } = offer.draft;
  return (
    <section
      aria-labelledby="support-draft-title"
      data-testid={`support-draft-${offer.kind}`}
      className="max-w-3xl space-y-2 rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-3 text-sm text-[var(--status-warn-text)]"
    >
      <h2 id="support-draft-title" className="font-medium">
        {recover ? 'Khôi phục bản nháp' : 'Bản nháp đã được lưu ở nơi khác'}
      </h2>
      <p>
        Bản nháp lưu lúc <span className="tabular-nums">{savedTime(savedAt)}</span>.
        {recover ? '' : ' Nội dung đang nhập khác với bản nháp này.'}
      </p>
      <dl className="space-y-1">
        <div>
          <dt className="inline font-medium">Tiêu đề: </dt>
          <dd className="inline break-words">{preview(fields.subject)}</dd>
        </div>
        <div>
          <dt className="inline font-medium">Mô tả: </dt>
          <dd className="inline break-words">{preview(fields.description)}</dd>
        </div>
      </dl>
      {discard === 'failed' && (
        <p role="alert" data-testid="support-draft-discard-failed">
          {blocked
            ? 'Tài khoản không có quyền bỏ bản nháp đã lưu. Chọn khôi phục hoặc bỏ để tiếp tục nhập; bản nháp trên máy chủ sẽ tự hết hạn.'
            : 'Chưa bỏ được bản nháp. Bản nháp vẫn được giữ, vui lòng thử lại.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary"
          disabled={!live.includes('restore')}
          onClick={() => onChoose('restore')}
        >
          {recover ? 'Khôi phục bản nháp' : 'Dùng bản nháp đã lưu'}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={!live.includes(recover ? 'discard' : 'keep')}
          onClick={() => onChoose(recover ? 'discard' : 'keep')}
        >
          {busy ? 'Đang bỏ bản nháp…' : recover ? 'Bỏ bản nháp' : 'Giữ nội dung đang nhập'}
        </button>
      </div>
    </section>
  );
}

/** One live line; "saved" only after a 200 for exactly the text on screen. */
export function DraftStatus({ draft, signedIn }: { draft: DraftSnapshot; signedIn: boolean }) {
  let text = '';
  if (!signedIn) {
    if (draft.dirty) text = 'Bản nháp chưa lưu sẽ được lưu sau khi bạn đăng nhập lại.';
  } else if (draft.blocked) {
    text = '';
  } else if (draft.phase === 'saving') {
    text = 'Đang lưu bản nháp…';
  } else if (draft.phase === 'failed') {
    text = 'Chưa lưu được bản nháp. Nội dung vẫn còn trên màn hình.';
  } else if (draft.phase === 'saved' && !draft.dirty && draft.savedAt) {
    text = `Đã lưu bản nháp lúc ${savedTime(draft.savedAt)}.`;
  }
  return (
    <p
      role="status"
      aria-live="polite"
      data-testid="support-draft-status"
      className="text-xs text-[var(--text-muted)]"
    >
      {text}
    </p>
  );
}
