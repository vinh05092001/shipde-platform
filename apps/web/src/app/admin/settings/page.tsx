'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import { PlatformSettingCard } from './PlatformSettingCard';
import { sections, type Setting, settingsRequest } from './platform-settings-api';

function Settings({ session }: { session: string }) {
  const [items, setItems] = useState<Setting[] | null>(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    settingsRequest<Setting[]>(session, '', 'GET', undefined, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) setItems(data);
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setFailure(err.message);
      });
    return () => abort.abort();
  }, [session, attempt]);
  if (failure)
    return (
      <div className="space-y-2">
        <p role="alert">{failure}</p>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setFailure('');
            setAttempt((value) => value + 1);
          }}
        >
          Tải lại
        </button>
      </div>
    );
  if (!items) return <p role="status">Đang tải cài đặt…</p>;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {sections.map((section) => {
        const item = items.find((s) => s.key === section[0]);
        return item ? (
          <PlatformSettingCard key={item.key} section={section} initial={item} session={session} />
        ) : null;
      })}
    </div>
  );
}

export default function PlatformSettingsPage() {
  const { token, user, isHydrating } = useAuth();
  const stored = useStoredToken();
  const session =
    token && token === stored && String(user?.role ?? '') === 'PLATFORM_ADMIN' ? token : null;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8">
      <header>
        <h1 className="text-2xl font-bold">Cài đặt nền tảng</h1>
        <p className="text-sm">
          Quản lý khóa của Ship Dễ và các tính năng dùng chung. Không nhập mật khẩu của hãng.
        </p>
      </header>
      {session ? (
        <Settings key={session} session={session} />
      ) : isHydrating ? null : (
        <p role="alert">Hãy đăng nhập bằng tài khoản quản trị nền tảng đã xác thực hai yếu tố.</p>
      )}
    </main>
  );
}
