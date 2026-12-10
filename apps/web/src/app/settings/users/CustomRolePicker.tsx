'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { useEffect, useState } from 'react';
import type { RoleItem } from '@shipde/contracts';

type Role = Pick<RoleItem, 'id' | 'name'>;
type RoleList = { kind: 'loading' | 'error' | 'forbidden' } | { kind: 'ready'; roles: Role[] };

export function CustomRolePicker({
  token,
  currentId,
  currentName,
  value,
  onChange,
  disabled,
}: {
  token: string;
  currentId: string | null;
  currentName?: string;
  value: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
}) {
  const [view, setView] = useState<RoleList>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await fetch(api + '/api/v1/roles', {
        headers: { Authorization: 'Bearer ' + token },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (controller.signal.aborted) return;
      if (res.status === 403) return setView({ kind: 'forbidden' });
      if (!res.ok) throw new Error();
      const { data } = await res.json();
      if (controller.signal.aborted) return;
      if (data?.can_manage_roles !== true) return setView({ kind: 'forbidden' });
      const roles = data.roles.filter((role: RoleItem) => role.is_system === false);
      setView({ kind: 'ready', roles });
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setView({ kind: 'error' });
    });
    return () => controller.abort();
  }, [token, attempt]);

  const currentLabel = currentName || currentId;
  if (view.kind !== 'ready') {
    return (
      <div className="space-y-1">
        {currentLabel && <p>Vai trò tùy chỉnh hiện tại: {currentLabel}</p>}
        {view.kind === 'loading' && <p role="status">Đang tải vai trò tùy chỉnh…</p>}
        {view.kind === 'error' && (
          <p role="alert">
            Không tải được danh sách vai trò tùy chỉnh.{' '}
            <button
              type="button"
              className="btn-secondary text-xs"
              onClick={() => {
                setView({ kind: 'loading' });
                setAttempt(attempt + 1);
              }}
            >
              Tải lại vai trò
            </button>
          </p>
        )}
      </div>
    );
  }
  return (
    <div>
      <label htmlFor="staff-edit-custom-role" className="mb-1 block font-bold text-slate-700">
        Vai trò tùy chỉnh
      </label>
      <select
        id="staff-edit-custom-role"
        className="modern-input w-full text-xs font-semibold"
        value={value ?? ''}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">Không dùng vai trò tùy chỉnh</option>
        {currentId && !view.roles.some((role) => role.id === currentId) && (
          <option value={currentId} disabled>
            {currentLabel}
          </option>
        )}
        {view.roles.map((role) => (
          <option key={role.id} value={role.id}>
            {role.name}
          </option>
        ))}
      </select>
    </div>
  );
}
