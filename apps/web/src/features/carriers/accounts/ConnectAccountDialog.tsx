'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import { useDialogFocus } from '../catalog/useDialogFocus';
import { connectAccount, newIdempotencyKey, type Failure } from './api';
import {
  EMPTY_DRAFT,
  connectBody,
  validateDraft,
  type ConnectDraft,
  type FieldErrors,
} from './form';

interface Props {
  shopId: string;
  shopName: string;
  token: string | null;
  onAccepted: (alias: string) => void;
  /** `unsure` is true when a sent request may have been committed without acknowledgement. */
  onDismiss: (unsure: boolean) => void;
  onOpenCatalog: () => void;
}

const FAILURE_TEXT: Record<Failure['kind'], string> = {
  invalid: 'Một số trường chưa hợp lệ. Sửa các trường được đánh dấu rồi gửi lại.',
  alias_conflict: 'Tên gợi nhớ đã được dùng cho tài khoản khác của cửa hàng. Chưa có gì được lưu.',
  key_conflict: 'Yêu cầu trước đó có nội dung khác. Chưa có gì được lưu; hãy gửi lại.',
  forbidden: 'Bạn không có quyền kết nối tài khoản hãng trong phạm vi này. Chưa có gì được lưu.',
  expired: 'Phiên đăng nhập đã hết hạn. Chưa có gì được lưu; vui lòng đăng nhập lại.',
  unavailable:
    'Dịch vụ kiểm tra kết nối chưa hoạt động cho môi trường này. Chưa có gì được lưu; thử lại sau.',
  unknown:
    'Chưa xác nhận được kết quả. Gửi lại sẽ dùng đúng yêu cầu này và không tạo thêm tài khoản.',
};

const LABEL = 'block text-sm font-semibold text-slate-800';

/** FEAT-CAR-02 Slice B: connect one GHN OBSERVE account at whole-shop scope (A1 contract). */
export function ConnectAccountDialog(props: Props) {
  const { shopId, shopName, token, onAccepted, onDismiss, onOpenCatalog } = props;
  // The credential lives only in this component's memory; unmounting discards it.
  const [draft, setDraft] = useState<ConnectDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  // The Idempotency-Key of the current submission; a field edit starts a new command.
  const [key, setKey] = useState<string | null>(null);
  const unsure = failure?.kind === 'unknown';
  const dialogRef = useDialogFocus(true, () => onDismiss(unsure));

  const set = (field: keyof ConnectDraft, value: string) => {
    setKey(null);
    setDraft((d) => ({ ...d, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (sending) return;
    const local = validateDraft(draft);
    if (Object.keys(local).length) {
      setErrors(local);
      setFailure(null);
      document.getElementById(`car-acc-${Object.keys(local)[0]}`)?.focus();
      return;
    }
    const commandKey = key ?? newIdempotencyKey();
    setKey(commandKey);
    setSending(true);
    const result = await connectAccount(token, commandKey, connectBody(draft, shopId));
    setSending(false);
    if (result.ok) {
      onAccepted(draft.alias.trim());
      return;
    }
    // Only an unknown outcome keeps the key, so the retry replays the same command.
    if (result.kind !== 'unknown') setKey(null);
    if (result.kind === 'forbidden' || result.kind === 'expired')
      setDraft((d) => ({ ...d, token: '' }));
    setErrors(
      result.kind === 'invalid'
        ? result.fields
        : result.kind === 'alias_conflict'
          ? { alias: 'Tên gợi nhớ này đã được dùng. Chọn tên khác.' }
          : {}
    );
    setFailure(result);
  };

  const field = (name: keyof ConnectDraft, label: string, input: React.ReactNode) => (
    <div className="space-y-1">
      <label htmlFor={`car-acc-${name}`} className={LABEL}>
        {label}
      </label>
      {input}
      {errors[name] && (
        <p id={`car-acc-${name}-error`} className="text-sm text-red-700">
          {errors[name]}
        </p>
      )}
    </div>
  );
  const inputProps = (name: keyof ConnectDraft) => ({
    id: `car-acc-${name}`,
    value: draft[name],
    readOnly: unsure,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(name, e.target.value),
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': errors[name] ? `car-acc-${name}-error` : undefined,
    className: 'modern-input',
  });

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-account-title"
      className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4"
      data-testid="connect-account-dialog"
    >
      <form
        noValidate
        onSubmit={submit}
        className="bg-white rounded-xl w-full max-w-lg max-h-full overflow-y-auto border border-slate-200 p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="connect-account-title" className="text-base font-bold text-slate-900">
            Kết nối tài khoản GHN
          </h2>
          <button type="button" className="btn-secondary" onClick={() => onDismiss(unsure)}>
            Đóng
          </button>
        </div>
        <dl className="grid grid-cols-3 gap-x-4 gap-y-1 text-sm text-slate-700">
          <dt className="font-semibold">Hãng</dt>
          <dd className="col-span-2">Giao Hàng Nhanh (GHN)</dd>
          <dt className="font-semibold">Quyền</dt>
          <dd className="col-span-2">Chỉ theo dõi (OBSERVE)</dd>
          <dt className="font-semibold">Phạm vi</dt>
          <dd className="col-span-2 break-words">Toàn cửa hàng: {shopName}</dd>
        </dl>
        <button type="button" className="btn-secondary" onClick={onOpenCatalog}>
          Xem GHN trong danh mục
        </button>
        {field('alias', 'Tên gợi nhớ', <input {...inputProps('alias')} maxLength={128} />)}
        <fieldset
          className="space-y-1"
          aria-describedby={errors.environment ? 'car-acc-environment-error' : undefined}
        >
          <legend className={LABEL}>Môi trường</legend>
          {(['sandbox', 'production'] as const).map((env, i) => (
            <label key={env} className="flex items-center gap-2 text-sm min-h-10">
              <input
                type="radio"
                name="environment"
                id={i === 0 ? 'car-acc-environment' : undefined}
                checked={draft.environment === env}
                disabled={unsure && draft.environment !== env}
                onChange={() => set('environment', env)}
              />
              {env === 'sandbox' ? 'Thử nghiệm (sandbox)' : 'Thật (production)'}
            </label>
          ))}
          {errors.environment && (
            <p id="car-acc-environment-error" className="text-sm text-red-700">
              {errors.environment}
            </p>
          )}
        </fieldset>
        {field(
          'external_account_ref',
          'Mã cửa hàng GHN (Shop ID)',
          <input {...inputProps('external_account_ref')} inputMode="numeric" />
        )}
        {field(
          'token',
          'API token GHN',
          <input {...inputProps('token')} type="password" autoComplete="off" spellCheck={false} />
        )}
        <p className="text-sm text-slate-600">
          Token chỉ được gửi tới máy chủ để lưu mã hoá; trình duyệt không lưu lại. Sau khi gửi, tài
          khoản ở trạng thái chờ kiểm tra và chưa được xác minh.
        </p>
        {failure && (
          <div
            role="alert"
            className="p-3 border border-red-200 bg-red-50 rounded-lg text-sm space-y-1"
          >
            <p className="text-red-800">{FAILURE_TEXT[failure.kind]}</p>
            {failure.kind === 'invalid' && failure.other && (
              <p className="text-red-800">Yêu cầu có dữ liệu không hợp lệ ngoài các trường trên.</p>
            )}
            {failure.correlationId && (
              <p className="text-slate-700">
                Mã tra cứu: <span className="font-mono">{failure.correlationId}</span>
              </p>
            )}
            {failure.kind === 'expired' && (
              <Link href="/" className="btn-secondary">
                Đăng nhập lại
              </Link>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={() => onDismiss(unsure)}>
            Huỷ
          </button>
          <button type="submit" className="btn-primary" disabled={sending} aria-busy={sending}>
            {sending ? 'Đang gửi…' : unsure ? 'Gửi lại yêu cầu' : 'Kết nối'}
          </button>
        </div>
      </form>
    </div>
  );
}
