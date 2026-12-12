import { CircleAlert } from 'lucide-react';
import type React from 'react';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { ConnectAccountChoices } from './ConnectAccountChoices';
import { GhnLinkFields } from './GhnLinkFields';
import type { ConnectDraft, FieldErrors } from './form';
import { LinkFailure } from './ghn-link-api';
import type { useGhnLink } from './useGhnLink';

const STORE_REFUSAL_ID = 'car-acc-store-refusal';

export function ConnectMethodFields({
  draft,
  errors,
  field,
  inputProps,
  link,
  locked,
  observeOnly = false,
  onChange,
}: {
  draft: ConnectDraft;
  errors: FieldErrors;
  field: (name: keyof ConnectDraft, label: string, input: React.ReactNode) => React.ReactNode;
  inputProps: (name: keyof ConnectDraft) => React.ComponentProps<'input'>;
  link: ReturnType<typeof useGhnLink>;
  locked: boolean;
  observeOnly?: boolean;
  onChange: (name: keyof ConnectDraft, value: string) => void;
}) {
  const storeRefused = link.failure === 'CARRIER_STORE_ALREADY_LINKED';
  return (
    <>
      {link.method === 'otp' ? (
        <>
          {field(
            'external_account_ref',
            'Mã cửa hàng GHN',
            <>
              <input
                {...inputProps('external_account_ref')}
                inputMode="numeric"
                {...(storeRefused && {
                  'aria-invalid': true,
                  'aria-describedby': STORE_REFUSAL_ID,
                })}
              />
              {storeRefused && (
                <div
                  id={STORE_REFUSAL_ID}
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
                >
                  <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      {new LinkFailure('CARRIER_STORE_ALREADY_LINKED').message}
                    </p>
                    <p>
                      Kiểm tra lại mã cửa hàng, hoặc liên hệ hỗ trợ nếu đây là cửa hàng của bạn.
                    </p>
                  </div>
                </div>
              )}
            </>
          )}
          <GhnLinkFields link={link} />
        </>
      ) : (
        <>
          <ConnectAccountChoices
            observeOnly={observeOnly}
            draft={draft}
            errors={errors}
            locked={locked}
            onChange={onChange}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            {draft.carrier_code === 'GHN' &&
              field(
                'external_account_ref',
                'Mã cửa hàng GHN',
                <input {...inputProps('external_account_ref')} inputMode="numeric" />
              )}
            {field(
              'token',
              `API token ${draft.carrier_code}`,
              <input
                {...inputProps('token')}
                type="password"
                autoComplete="off"
                spellCheck={false}
              />
            )}
          </div>
          <p className="text-sm text-(--text-muted)">
            Token được mã hoá trên máy chủ, không lưu trên trình duyệt. ShipDe tự kiểm tra sau khi
            ghi nhận yêu cầu.
          </p>
        </>
      )}
    </>
  );
}

export function ConnectMethodFooter({
  link,
  sending,
  retry,
  warehouseUnavailable,
  dismiss,
}: {
  link: ReturnType<typeof useGhnLink>;
  sending: boolean;
  retry: boolean;
  warehouseUnavailable: boolean;
  dismiss: () => void;
}) {
  return (
    <DialogFooter className="shrink-0 flex-row flex-wrap justify-end px-4 sm:px-6">
      <Button type="button" variant="secondary" className="min-h-11" onClick={dismiss}>
        {link.waiting ? 'Đóng và xem tài khoản' : 'Huỷ'}
      </Button>
      {link.waiting && link.challenge && (
        <Button
          type="button"
          className="min-h-11"
          disabled={link.pending || link.denied}
          aria-busy={link.pending}
          onClick={() => void link.run('recheck')}
        >
          {link.pending ? 'Đang kiểm tra…' : 'Kiểm tra lại kết quả'}
        </Button>
      )}
      {!link.waiting && (
        <Button
          type="submit"
          className="min-h-11"
          disabled={
            sending ||
            warehouseUnavailable ||
            (link.method === 'otp' &&
              (link.pending ||
                link.denied ||
                (link.challenge ? !link.mayVerify : link.cooldown > 0 || !link.environment)))
          }
          aria-busy={sending || link.pending}
        >
          {link.method === 'otp'
            ? link.pending
              ? 'Đang xử lý…'
              : link.challenge
                ? 'Xác nhận'
                : 'Gửi mã'
            : sending
              ? 'Đang gửi…'
              : retry
                ? 'Gửi lại yêu cầu'
                : 'Kết nối'}
        </Button>
      )}
    </DialogFooter>
  );
}
