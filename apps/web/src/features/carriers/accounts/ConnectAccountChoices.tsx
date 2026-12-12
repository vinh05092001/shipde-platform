import { useId, type ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { ENVIRONMENT_LABEL, type ConnectDraft, type FieldErrors } from './form';

const LABEL = 'text-sm font-semibold text-(--text-primary)';
const ERROR = 'text-sm text-(--status-risk-text)';

function RadioCard({
  label,
  description,
  warning,
  ...input
}: Pick<ComponentProps<'input'>, 'name' | 'id' | 'checked' | 'disabled' | 'onChange'> & {
  label: string;
  description: string;
  warning?: boolean;
}) {
  const descriptionId = useId();

  return (
    <label
      className={cn(
        'flex min-h-11 min-w-0 cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm',
        'has-checked:border-primary has-checked:bg-(--primary-subtle)',
        'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
        'has-disabled:cursor-not-allowed has-disabled:opacity-60',
        warning
          ? 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)'
          : 'border-border bg-card text-(--text-primary)'
      )}
    >
      <input
        {...input}
        type="radio"
        aria-label={label}
        aria-describedby={descriptionId}
        className="mt-0.5 size-4 shrink-0 accent-(--primary)"
      />
      <span className="grid gap-0.5">
        <span className="font-semibold leading-tight">{label}</span>
        <span id={descriptionId} className={cn('text-xs', !warning && 'text-(--text-secondary)')}>
          {description}
        </span>
      </span>
    </label>
  );
}

export function ConnectAccountChoices({
  draft,
  errors,
  locked,
  onChange,
  observeOnly = false,
}: {
  draft: ConnectDraft;
  errors: FieldErrors;
  locked: boolean;
  observeOnly?: boolean;
  onChange: (field: 'permission_profile' | 'environment', value: string) => void;
}) {
  return (
    <>
      <fieldset
        className="min-w-0 space-y-1.5"
        aria-describedby={`car-acc-profile-help${errors.permission_profile ? ' car-acc-permission_profile-error' : ''}`}
      >
        <legend className={LABEL}>Quyền tài khoản</legend>
        <div className="grid grid-cols-2 gap-2">
          {(['OBSERVE', 'ACTION'] as const)
            .filter((profile) => !observeOnly || profile === 'OBSERVE')
            .map((profile) => (
              <RadioCard
                key={profile}
                name="permission_profile"
                label={profile === 'OBSERVE' ? 'Chỉ theo dõi' : 'Cho phép thao tác'}
                description={
                  profile === 'OBSERVE' ? 'Chỉ đọc dữ liệu vận đơn.' : 'Gửi lệnh vận đơn.'
                }
                checked={draft.permission_profile === profile}
                disabled={locked && draft.permission_profile !== profile}
                onChange={() => onChange('permission_profile', profile)}
              />
            ))}
        </div>
        <p id="car-acc-profile-help" className="text-xs text-(--text-secondary)">
          {draft.permission_profile === 'ACTION'
            ? 'Cần quyền cấp phép và xác thực hai yếu tố gần đây. ShipDe chỉ có thể tạo, cập nhật hoặc huỷ vận đơn sau khi kết nối được xác minh và hãng hỗ trợ thao tác.'
            : 'ShipDe chỉ đọc dữ liệu và không gửi lệnh vận đơn qua tài khoản này.'}
        </p>
        {errors.permission_profile && (
          <p id="car-acc-permission_profile-error" className={ERROR}>
            {errors.permission_profile}
          </p>
        )}
      </fieldset>
      <p className="text-sm text-(--text-secondary)">
        Môi trường sẽ dùng: <strong>{ENVIRONMENT_LABEL[draft.environment]}</strong>
      </p>
      <details
        className="rounded-lg border border-border"
        open={errors.environment ? true : undefined}
      >
        <summary className="min-h-11 cursor-pointer rounded-lg px-3 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          Nâng cao
        </summary>
        <div className="space-y-2 px-3 pb-3">
          <p className="text-sm text-(--text-secondary)">Dán lại token nếu bạn đổi môi trường.</p>
          <fieldset
            className="min-w-0 space-y-1.5"
            aria-describedby={errors.environment ? 'car-acc-environment-error' : undefined}
          >
            <legend className={LABEL}>Môi trường</legend>
            <div className="grid grid-cols-2 gap-2">
              {(['sandbox', 'production'] as const).map((env, i) => (
                <RadioCard
                  key={env}
                  name="environment"
                  id={i === 0 ? 'car-acc-environment' : undefined}
                  label={ENVIRONMENT_LABEL[env]}
                  description={env === 'sandbox' ? 'Dùng để kiểm thử.' : 'Dùng với dữ liệu thật.'}
                  warning={env === 'production'}
                  checked={draft.environment === env}
                  disabled={locked && draft.environment !== env}
                  onChange={() => onChange('environment', env)}
                />
              ))}
            </div>
            {errors.environment && (
              <p id="car-acc-environment-error" className={ERROR}>
                {errors.environment}
              </p>
            )}
          </fieldset>
        </div>
      </details>
    </>
  );
}
