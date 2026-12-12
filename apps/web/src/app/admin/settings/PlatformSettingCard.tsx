'use client';

import { type FormEvent, useState } from 'react';
import { checks, type Section, type Setting, settingsRequest } from './platform-settings-api';

const sources: Record<Setting['source'], string> = {
  PLATFORM: 'Đã lưu trong Ship Dễ',
  ENV: 'Đang dùng cấu hình máy chủ',
  DEFAULT: 'Đang dùng cấu hình mặc định',
  CLEARED: 'Đã xóa, không dùng cấu hình máy chủ dự phòng',
  UNSET: 'Chưa cài đặt',
  UNAVAILABLE: 'Không đọc được cấu hình đã lưu',
};

export function PlatformSettingCard({
  section,
  initial,
  session,
}: {
  section: Section;
  initial: Setting;
  session: string;
}) {
  const [setting, setSetting] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ text: string; error: boolean } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [key, title, primaryLabel, secondaryLabel] = section;
  const isFlag = primaryLabel === null;

  async function save(value: { primary: string; secondary?: string } | boolean | null) {
    if (busy) return;
    setBusy(true);
    setOutcome(null);
    try {
      const result = await settingsRequest<Setting>(session, '/' + key, 'PUT', {
        revision: setting.revision,
        value,
      });
      if (result.key !== key) throw new Error('Chưa nhận được xác nhận lưu cài đặt.');
      setSetting(result);
      setConfirmClear(false);
      setOutcome({ text: value === null ? 'Đã xóa khóa.' : 'Đã lưu cài đặt.', error: false });
    } catch (err) {
      setOutcome({ text: (err as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    if (busy) return;
    setBusy(true);
    setOutcome(null);
    try {
      const { result } = await settingsRequest<{ result: keyof typeof checks }>(
        session,
        '/' + key + '/check',
        'POST'
      );
      setOutcome({
        text: Object.hasOwn(checks, result) ? checks[result] : checks.UNAVAILABLE,
        error: false,
      });
    } catch (err) {
      setOutcome({ text: (err as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  function replace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    event.currentTarget.reset(); // Never retain either credential in React state after submission.
    const secondary = input.get('secondary');
    void save({
      primary: String(input.get('primary') ?? ''),
      ...(typeof secondary === 'string' && { secondary }),
    });
  }

  return (
    <section aria-labelledby={key} className="panel min-w-0 space-y-3 p-4">
      <h2 id={key} className="font-semibold">
        {title}
      </h2>
      <p className="text-sm">{sources[setting.source]}</p>
      {isFlag ? (
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={setting.enabled === true}
            disabled={busy}
            onChange={(event) => void save(event.currentTarget.checked)}
          />
          {setting.enabled ? 'Đang bật' : 'Đang tắt'}
        </label>
      ) : (
        <>
          {setting.primary_suffix && (
            <p className="text-sm">Khóa hiện tại: ••••{setting.primary_suffix}</p>
          )}
          {setting.secondary_suffix && (
            <p className="text-sm">Mã đối tác: ••••{setting.secondary_suffix}</p>
          )}
          <form className="space-y-3" onSubmit={replace} autoComplete="off">
            <label className="block text-sm">
              {primaryLabel}
              <input
                className="input block w-full"
                name="primary"
                type="password"
                minLength={5}
                maxLength={4096}
                autoComplete="new-password"
                required
                disabled={busy}
              />
            </label>
            {secondaryLabel && (
              <label className="block text-sm">
                {secondaryLabel}
                <input
                  className="input block w-full"
                  name="secondary"
                  type="password"
                  maxLength={128}
                  autoComplete="new-password"
                  required
                  disabled={busy}
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" type="submit" disabled={busy}>
                Lưu khóa mới
              </button>
              {secondaryLabel && (
                <button
                  className="btn-secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void check()}
                >
                  Kiểm tra
                </button>
              )}
              <button
                className="btn-secondary"
                type="button"
                disabled={busy || setting.source === 'CLEARED'}
                onClick={() => setConfirmClear(true)}
              >
                Xóa khóa
              </button>
            </div>
          </form>
          {confirmClear && (
            <div className="space-y-2">
              <p>Xóa khóa sẽ ngừng dùng khóa hiện tại và không dùng khóa dự phòng trên máy chủ.</p>
              <div className="flex flex-wrap gap-2">
                <button
                  className="btn-secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void save(null)}
                >
                  Xác nhận xóa
                </button>
                <button
                  className="btn-secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmClear(false)}
                >
                  Quay lại
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {busy && <p role="status">Đang xử lý…</p>}
      {outcome && <p role={outcome.error ? 'alert' : 'status'}>{outcome.text}</p>}
    </section>
  );
}
