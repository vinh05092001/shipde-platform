'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  CreditCard,
  Edit3,
  RefreshCw,
  Save,
  Settings,
  ShieldAlert,
  Store,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { LifecycleBadge, stateOf } from '@/features/shop-lifecycle/lifecycle';
import type { ShopProfile, UpdateShopProfileInput } from '@shipde/contracts';
import { SUPPORTED_TIMEZONES, isValidTimeZone } from '@shipde/contracts';

export interface ShopProfileFormState {
  name: string;
  legal_name: string;
  tax_code: string;
  contact_email: string;
  contact_phone: string;
  legal_address: string;
  billing_email: string;
  billing_address: string;
  bank_name: string;
  bank_account_number: string;
  bank_account_name: string;
  bank_branch: string;
  timezone: string;
  currency: string;
  default_fee_payer: 'SHOP' | 'RECIPIENT';
  default_weight_unit: 'g' | 'kg';
  auto_routing_enabled: boolean;
  operating_notes: string;
}

export interface ShopProfileFormProps {
  initialProfile?: ShopProfile | null;
  initialLoading?: boolean;
  initialMode?: 'view' | 'edit';
  initialCanEdit?: boolean;
  initialError?: string | null;
  forbidden?: boolean;
  initialSuccess?: string | null;
  initialValidationErrors?: Record<string, string>;
  initialFormState?: Partial<ShopProfileFormState>;
  onSave?: (data: UpdateShopProfileInput) => Promise<void>;
  onRefresh?: () => void;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TAX_CODE_REGEX = /^[0-9]{10}(-[0-9]{3})?$/;
const PHONE_REGEX = /^(0|\+84)[35789][0-9]{8}$/;
const BANK_ACCOUNT_REGEX = /^[0-9A-Za-z]{6,30}$/;

export function validateShopProfileForm(form: ShopProfileFormState): {
  isValid: boolean;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};

  if (!form.name || form.name.trim().length < 2) {
    errors.name = 'Tên cửa hàng phải có ít nhất 2 ký tự';
  } else if (form.name.trim().length > 255) {
    errors.name = 'Tên cửa hàng không được vượt quá 255 ký tự';
  }

  if (form.tax_code && form.tax_code.trim()) {
    const trimmed = form.tax_code.trim();
    if (!TAX_CODE_REGEX.test(trimmed)) {
      errors.tax_code = 'Mã số thuế không hợp lệ (10 số hoặc 13 số định dạng 0123456789-001)';
    }
  }

  if (form.contact_email && form.contact_email.trim()) {
    if (!EMAIL_REGEX.test(form.contact_email.trim())) {
      errors.contact_email = 'Email liên hệ không hợp lệ';
    }
  }

  if (form.contact_phone && form.contact_phone.trim()) {
    const cleanPhone = form.contact_phone.trim().replace(/[\s.-]/g, '');
    if (!PHONE_REGEX.test(cleanPhone)) {
      errors.contact_phone = 'Số điện thoại không hợp lệ theo định dạng Việt Nam';
    }
  }

  if (form.billing_email && form.billing_email.trim()) {
    if (!EMAIL_REGEX.test(form.billing_email.trim())) {
      errors.billing_email = 'Email nhận hóa đơn không hợp lệ';
    }
  }

  if (form.bank_account_number && form.bank_account_number.trim()) {
    const cleanAcc = form.bank_account_number.trim().replace(/[\s-]/g, '');
    if (!BANK_ACCOUNT_REGEX.test(cleanAcc)) {
      errors.bank_account_number = 'Số tài khoản ngân hàng không hợp lệ (từ 6 đến 30 ký tự)';
    }
  }

  if (form.timezone && form.timezone.trim()) {
    if (!isValidTimeZone(form.timezone)) {
      errors.timezone = 'Múi giờ không hợp lệ';
    }
  }

  if (form.currency && form.currency.trim()) {
    const trimmed = form.currency.trim();
    if (trimmed !== 'VND') {
      errors.currency = 'Đơn vị tiền tệ mặc định phải là VND';
    }
  }

  if (form.operating_notes && form.operating_notes.length > 1000) {
    errors.operating_notes = 'Ghi chú vận hành không được vượt quá 1000 ký tự';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}

type TextField = {
  key: Exclude<keyof ShopProfileFormState, 'auto_routing_enabled'>;
  label: string;
  type?: 'email' | 'tel' | 'textarea';
  mono?: boolean;
  hint?: string;
};

const legalFields: TextField[] = [
  { key: 'name', label: 'Tên hiển thị shop' },
  { key: 'legal_name', label: 'Tên pháp lý công ty hoặc hộ kinh doanh' },
  {
    key: 'tax_code',
    label: 'Mã số thuế',
    mono: true,
    hint: '10 chữ số hoặc mã chi nhánh có dạng 0123456789-001.',
  },
  { key: 'contact_email', label: 'Email liên hệ', type: 'email' },
  { key: 'contact_phone', label: 'Số điện thoại liên hệ', type: 'tel' },
  { key: 'legal_address', label: 'Địa chỉ trụ sở', type: 'textarea' },
];

const billingFields: TextField[] = [
  { key: 'billing_email', label: 'Email nhận hóa đơn GTGT', type: 'email' },
  { key: 'billing_address', label: 'Địa chỉ xuất hóa đơn', type: 'textarea' },
  { key: 'bank_name', label: 'Ngân hàng thụ hưởng' },
  { key: 'bank_account_number', label: 'Số tài khoản nhận COD', mono: true },
  { key: 'bank_account_name', label: 'Tên chủ tài khoản', hint: 'Nhập tên in hoa, không dấu.' },
  { key: 'bank_branch', label: 'Chi nhánh ngân hàng' },
];

const notesField: TextField = {
  key: 'operating_notes',
  label: 'Ghi chú giao hàng',
  type: 'textarea',
};
const profileFields = [...legalFields, ...billingFields];
const grid = 'grid min-w-0 gap-4 lg:grid-cols-2';
const fieldGrid = 'grid min-w-0 gap-x-6 gap-y-4 sm:grid-cols-2';
const timezoneLabel = (zone: string) =>
  zone === 'Asia/Ho_Chi_Minh'
    ? 'Giờ Việt Nam (UTC+7)'
    : zone === 'UTC'
      ? 'Giờ quốc tế (UTC)'
      : zone;

export function ShopProfileForm({
  initialProfile = null,
  initialLoading = false,
  initialMode = 'view',
  initialCanEdit = true,
  initialError = null,
  initialSuccess = null,
  forbidden = false,
  initialValidationErrors = {},
  initialFormState = {},
  onSave,
  onRefresh,
}: ShopProfileFormProps) {
  const [mode, setMode] = useState<'view' | 'edit'>(initialMode);
  const profile = initialProfile;
  const loading = initialLoading;
  const [submitting, setSubmitting] = useState<boolean>(false);
  const canEdit = initialCanEdit;
  const [submitError, setSubmitError] = useState<string | null>(null);
  const errorMessage = (canEdit ? submitError : null) ?? initialError;
  const [successMessage, setSuccessMessage] = useState<string | null>(initialSuccess);
  const [validationErrors, setValidationErrors] =
    useState<Record<string, string>>(initialValidationErrors);

  const buildFormState = (
    sourceProfile: ShopProfile | null,
    overrides: Partial<ShopProfileFormState> = {}
  ): ShopProfileFormState => ({
    name: sourceProfile?.name || '',
    legal_name: sourceProfile?.legal_name || '',
    tax_code: sourceProfile?.tax_code || '',
    contact_email: sourceProfile?.contact_email || '',
    contact_phone: sourceProfile?.contact_phone || '',
    legal_address: sourceProfile?.legal_address || '',
    billing_email: sourceProfile?.billing_email || '',
    billing_address: sourceProfile?.billing_address || '',
    bank_name: sourceProfile?.bank_name || '',
    bank_account_number: sourceProfile?.bank_account_number || '',
    bank_account_name: sourceProfile?.bank_account_name || '',
    bank_branch: sourceProfile?.bank_branch || '',
    timezone: sourceProfile?.timezone || 'Asia/Ho_Chi_Minh',
    currency: sourceProfile?.currency || 'VND',
    default_fee_payer: sourceProfile?.default_fee_payer || 'SHOP',
    default_weight_unit: sourceProfile?.default_weight_unit || 'g',
    auto_routing_enabled: sourceProfile?.auto_routing_enabled ?? false,
    operating_notes: sourceProfile?.operating_notes || '',
    ...overrides,
  });

  const [formState, setFormState] = useState<ShopProfileFormState>(() =>
    buildFormState(initialProfile, initialFormState)
  );

  const editTarget = useRef<string | null>(null);
  useEffect(() => {
    if (mode === 'edit' && editTarget.current) {
      document.getElementById(editTarget.current)?.focus();
      editTarget.current = null;
    }
  }, [mode]);

  const startEdit = (id = 'name-input') => {
    editTarget.current = id;
    setFormState(buildFormState(profile));
    setSubmitError(null);
    setSuccessMessage(null);
    setMode('edit');
  };

  const handleChange = (field: keyof ShopProfileFormState, value: string | boolean) => {
    setFormState((prev) => ({
      ...prev,
      [field]: value,
    }));
    if (validationErrors[field]) {
      setValidationErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handleCancel = () => {
    setValidationErrors({});
    setSubmitError(null);
    setMode('view');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !onSave || !canEdit) return;
    setSubmitError(null);
    setSuccessMessage(null);

    const { isValid, errors } = validateShopProfileForm(formState);
    if (!isValid) {
      setValidationErrors(errors);
      return;
    }

    setSubmitting(true);
    try {
      await onSave({
        name: formState.name,
        legal_name: formState.legal_name || null,
        tax_code: formState.tax_code || null,
        contact_email: formState.contact_email || null,
        contact_phone: formState.contact_phone || null,
        legal_address: formState.legal_address || null,
        billing_email: formState.billing_email || null,
        billing_address: formState.billing_address || null,
        bank_name: formState.bank_name || null,
        bank_account_number: formState.bank_account_number || null,
        bank_account_name: formState.bank_account_name
          ? formState.bank_account_name.toUpperCase()
          : null,
        bank_branch: formState.bank_branch || null,
        timezone: formState.timezone,
        currency: formState.currency,
        default_fee_payer: formState.default_fee_payer,
        default_weight_unit: formState.default_weight_unit,
        auto_routing_enabled: formState.auto_routing_enabled,
        operating_notes: formState.operating_notes || null,
      });
      setSuccessMessage('Đã cập nhật hồ sơ shop thành công');
      setMode('view');
    } catch {
      setSubmitError('Nội dung bạn nhập vẫn còn. Hãy thử lưu lại.');
    } finally {
      setSubmitting(false);
    }
  };

  const editing = mode === 'edit' && canEdit;
  const available = Boolean(profile) && !loading && !forbidden;
  const complete = profileFields.filter(({ key }) => String(profile?.[key] ?? '').trim()).length;
  const lifecycle = stateOf(null, profile?.status);
  const sectionStatus = lifecycle ? (
    <LifecycleBadge state={lifecycle} />
  ) : profile?.status ? (
    <span className="break-all font-mono text-meta text-(--text-muted)">{profile.status}</span>
  ) : null;

  function textField(field: TextField) {
    const { key, label, type, mono, hint } = field;
    const slug = key.replaceAll('_', '-');
    const id = `${slug}-input`;
    const value = profile?.[key];
    if (!editing) {
      return (
        <div key={key} className="min-w-0">
          <dt className="text-meta text-(--text-muted)">{label}</dt>
          <dd data-testid={`view-${slug}`} className="mt-1 wrap-anywhere text-sm font-medium">
            {typeof value === 'string' && value.trim() ? (
              <span className={mono ? 'font-mono' : undefined}>{value}</span>
            ) : (
              <span className="text-(--text-muted)">
                Chưa thiết lập
                {canEdit && (
                  <>
                    {' '}
                    ·{' '}
                    <button
                      type="button"
                      className="text-(--primary) underline underline-offset-2"
                      aria-label={`Thêm ${label.toLocaleLowerCase('vi')}`}
                      onClick={() => startEdit(id)}
                    >
                      Thêm
                    </button>
                  </>
                )}
              </span>
            )}
          </dd>
        </div>
      );
    }
    const error = validationErrors[key];
    const props = {
      id,
      value: formState[key],
      required: key === 'name',
      'data-testid': `input-${slug}`,
      'aria-invalid': Boolean(error),
      'aria-describedby': error || hint ? `${id}-hint` : undefined,
      className: `input min-w-0 ${mono ? 'font-mono' : ''}`,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        handleChange(
          key,
          key === 'bank_account_name' ? event.target.value.toUpperCase() : event.target.value
        ),
    };
    return (
      <div key={key} className="min-w-0">
        <label htmlFor={id} className="mb-1 block font-medium">
          {label}
          {key === 'name' && ' *'}
        </label>
        {type === 'textarea' ? (
          <textarea {...props} rows={2} />
        ) : (
          <input {...props} type={type ?? 'text'} />
        )}
        {(error || hint) && (
          <p
            id={`${id}-hint`}
            className={
              error ? 'text-meta text-(--status-risk-text)' : 'text-meta text-(--text-muted)'
            }
          >
            {error || hint}
          </p>
        )}
      </div>
    );
  }

  const Fields = editing ? 'div' : 'dl';
  const Wrapper = editing ? 'form' : 'div';
  const header = (
    <PageHeader
      icon={Store}
      title="Hồ sơ shop"
      description={
        available && profile ? (
          <>
            Thông tin pháp lý, thanh toán và vận hành của{' '}
            <span className="wrap-anywhere" data-testid="shop-name-title">
              {profile.name}
            </span>
            .
          </>
        ) : (
          'Thông tin pháp lý, thanh toán và vận hành của shop.'
        )
      }
      meta={
        available && (
          <div
            title="Số mục pháp lý và thanh toán đã điền"
            className="flex items-center gap-2 rounded-full bg-(--bg-card) px-3 py-1 text-meta text-(--text-secondary)"
          >
            <meter
              aria-label="Mức độ hoàn thiện hồ sơ"
              className="w-12"
              min={0}
              max={profileFields.length}
              value={complete}
            />
            <span className="tabular-nums">{`Hồ sơ hoàn thiện ${complete}/${profileFields.length}`}</span>
          </div>
        )
      }
      secondaryActions={
        available &&
        editing && (
          <button
            type="button"
            onClick={handleCancel}
            disabled={submitting}
            className="btn-secondary"
            data-testid="cancel-edit-button"
          >
            Hủy bỏ
          </button>
        )
      }
      primaryAction={
        available &&
        canEdit &&
        (editing ? (
          <button
            type="submit"
            form="shop-profile-form"
            disabled={submitting}
            className="btn-primary"
            data-testid="save-shop-button"
            key="save"
          >
            {submitting ? <RefreshCw size={16} className="animate-spin" /> : <Save size={16} />} Lưu
            thay đổi
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            data-testid="edit-shop-button"
            key="edit"
            onClick={() => startEdit()}
          >
            <Edit3 size={16} /> Chỉnh sửa hồ sơ
          </button>
        ))
      }
    />
  );
  if (forbidden) {
    return (
      <>
        {header}
        <EmptyState
          testId="shop-profile-forbidden-state"
          icon={ShieldAlert}
          title="Bạn không có quyền xem hồ sơ shop."
          description="Liên hệ chủ shop để được cấp quyền."
          action={
            <Link className="btn-secondary" href="/">
              Về tổng quan
            </Link>
          }
        />
      </>
    );
  }
  if (loading) {
    return (
      <>
        {header}
        <div className={grid} data-testid="shop-profile-loading" aria-busy="true">
          <span className="sr-only">Đang tải hồ sơ cửa hàng...</span>
          {['legal', 'billing', 'defaults'].map((section) => (
            <div
              key={section}
              className={`section-card space-y-4 p-5 motion-safe:animate-pulse ${section === 'defaults' ? 'lg:col-span-2' : ''}`}
              aria-hidden="true"
            >
              <div className="h-5 w-1/2 rounded bg-(--bg-hover)" />
              <div className="grid grid-cols-2 gap-4">
                {[1, 2, 3, 4, 5, 6].map((row) => (
                  <div key={row} className="h-9 rounded bg-(--bg-subtle)" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </>
    );
  }
  const retryAction = onRefresh && (
    <button
      type="button"
      onClick={onRefresh}
      data-testid="retry-error-button"
      className="btn-secondary"
    >
      Thử lại
    </button>
  );
  const feePayers = { SHOP: 'Shop thanh toán', RECIPIENT: 'Người nhận thanh toán' };
  const weightUnits = { g: 'Gam (g)', kg: 'Kilôgam (kg)' };
  return (
    <div className="min-w-0 space-y-4" data-testid="shop-profile-container">
      {header}
      {errorMessage && (
        <EmptyState
          icon={AlertTriangle}
          title={submitError ? 'Chưa lưu được hồ sơ shop' : 'Không thể tải hồ sơ shop'}
          description={errorMessage}
          testId="shop-profile-error-banner"
          action={
            submitError ? (
              <button
                type="submit"
                form="shop-profile-form"
                disabled={submitting}
                className="btn-secondary"
              >
                Thử lưu lại
              </button>
            ) : (
              retryAction
            )
          }
        />
      )}
      {!profile && !errorMessage && (
        <EmptyState
          icon={Store}
          title="Chưa có hồ sơ shop"
          description="Hãy tải lại để kiểm tra thông tin của shop."
          action={retryAction}
        />
      )}
      {profile && (
        <>
          {!canEdit && (
            <p
              data-testid="shop-profile-forbidden-banner"
              className="flex items-center gap-2 text-sm text-(--text-secondary)"
            >
              <ShieldAlert size={16} />
              Bạn chỉ có quyền xem hồ sơ shop.
            </p>
          )}
          {successMessage && (
            <p
              role="status"
              data-testid="shop-profile-success-banner"
              className="flex items-center gap-2 rounded-lg bg-(--status-ok-bg) p-3 text-(--status-ok-text)"
            >
              <CheckCircle2 size={18} />
              {successMessage}
            </p>
          )}
          <Wrapper
            id={editing ? 'shop-profile-form' : undefined}
            onSubmit={editing ? handleSubmit : undefined}
            noValidate={editing || undefined}
            className={grid}
            data-testid={editing ? 'shop-profile-edit-form' : 'shop-profile-view-grid'}
          >
            <SectionCard
              title="Thông tin pháp lý"
              description="Danh tính và thông tin liên hệ của shop."
              icon={Building2}
              actions={sectionStatus}
            >
              {profile.code && (
                <p className="mb-4 text-meta text-(--text-muted)">
                  Mã shop <span className="font-mono wrap-anywhere">{profile.code}</span>
                </p>
              )}
              <Fields className={fieldGrid}>{legalFields.map(textField)}</Fields>
            </SectionCard>
            <SectionCard
              title="Thanh toán và đối soát"
              description="Thông tin xuất hóa đơn và tài khoản nhận COD."
              icon={CreditCard}
            >
              <Fields className={fieldGrid}>{billingFields.map(textField)}</Fields>
            </SectionCard>
            <SectionCard
              title="Mặc định vận hành"
              description="Các thiết lập áp dụng khi tạo vận đơn."
              icon={Settings}
              className="lg:col-span-2"
            >
              <Fields className={`${fieldGrid} lg:grid-cols-3`}>
                {editing ? (
                  <>
                    <label className="space-y-1">
                      <span>Múi giờ vận hành</span>
                      <select
                        id="timezone-select"
                        className="input"
                        data-testid="select-timezone"
                        value={formState.timezone}
                        onChange={(e) => handleChange('timezone', e.target.value)}
                      >
                        {SUPPORTED_TIMEZONES.map(({ value }) => (
                          <option key={value} value={value}>
                            {timezoneLabel(value)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span>Bên trả cước mặc định</span>
                      <select
                        className="input"
                        data-testid="select-fee-payer"
                        value={formState.default_fee_payer}
                        onChange={(e) => handleChange('default_fee_payer', e.target.value)}
                      >
                        {Object.entries(feePayers).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span>Đơn vị khối lượng</span>
                      <select
                        className="input"
                        data-testid="select-weight-unit"
                        value={formState.default_weight_unit}
                        onChange={(e) => handleChange('default_weight_unit', e.target.value)}
                      >
                        {Object.entries(weightUnits).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="self-start flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-(--primary)"
                        data-testid="checkbox-auto-routing"
                        checked={formState.auto_routing_enabled}
                        onChange={(e) => handleChange('auto_routing_enabled', e.target.checked)}
                      />
                      Tự động đề xuất hãng vận chuyển
                    </label>
                  </>
                ) : (
                  <>
                    {[
                      ['Múi giờ vận hành', timezoneLabel(profile.timezone)],
                      ['Tiền tệ thanh toán', profile.currency],
                      ['Bên trả cước mặc định', feePayers[profile.default_fee_payer]],
                      ['Đơn vị khối lượng', weightUnits[profile.default_weight_unit]],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-meta text-(--text-muted)">{label}</dt>
                        <dd className="mt-1 text-sm font-medium">{value}</dd>
                      </div>
                    ))}
                    <div>
                      <dt className="text-meta text-(--text-muted)">
                        Tự động đề xuất hãng vận chuyển
                      </dt>
                      <dd className="mt-1">
                        <StatusBadge
                          tone={profile.auto_routing_enabled ? 'ok' : 'neutral'}
                          label={profile.auto_routing_enabled ? 'Đang bật' : 'Đã tắt'}
                        />
                      </dd>
                    </div>
                  </>
                )}
                {textField(notesField)}
              </Fields>
            </SectionCard>
          </Wrapper>
        </>
      )}
    </div>
  );
}
