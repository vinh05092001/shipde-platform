import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { ENVIRONMENT_LABEL } from './form';
import { GHN_OTP_MAX_LENGTH, GHN_OTP_MIN_LENGTH, LinkFailure } from './ghn-link-api';
import type { useGhnLink } from './useGhnLink';

type State = ReturnType<typeof useGhnLink>;
export function GhnLinkFeedback({ link, onSignIn }: { link: State; onSignIn: () => void }) {
  const failure = link.failure === 'CARRIER_STORE_ALREADY_LINKED' ? null : link.failure;
  return (
    <>
      {link.waiting ? (
        <div role="status" className="space-y-1">
          <p>Kết nối đang chờ đối chiếu với GHN.</p>
          {failure === 'CARRIER_ACCOUNT_ALIAS_CONFLICT' && (
            <p>Tên gợi nhớ đã được dùng cho tài khoản khác.</p>
          )}
          {failure === 'FORBIDDEN' && <p>{new LinkFailure(failure).message}</p>}
          {link.challenge
            ? 'Nếu vẫn chưa xác nhận được kết nối, hãy liên hệ hỗ trợ Ship Dễ.'
            : 'Hãy liên hệ hỗ trợ Ship Dễ để xác nhận kết nối.'}
        </div>
      ) : (
        (link.error || failure) && (
          <p role="alert" className="text-sm text-(--status-risk-text)">
            {link.error || (failure && new LinkFailure(failure).message)}
          </p>
        )
      )}
      {link.failure === 'EXPIRED_SESSION' && (
        <Link href="/" className="btn-secondary min-h-11" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      )}
    </>
  );
}

export function GhnLinkFields({ link }: { link: State }) {
  if (link.waiting) return null;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0 text-sm font-semibold">
          Số điện thoại chủ cửa hàng GHN
          <input
            className="modern-input min-h-11"
            type="tel"
            autoComplete="off"
            maxLength={11}
            disabled={link.locked}
            value={link.challenge?.masked_phone ?? link.phone}
            onChange={(e) => link.setPhone(e.target.value)}
          />
        </label>
        <label className="block min-w-0 text-sm font-semibold">
          Môi trường
          <select
            className="modern-input min-h-11"
            value={link.environment ?? ''}
            disabled={link.locked}
            onChange={(e) => {
              link.clearStoreRefusal();
              link.setEnvironment(e.target.value === 'sandbox' ? 'sandbox' : 'production');
            }}
          >
            {link.environments.map((env) => (
              <option key={env} value={env}>
                {ENVIRONMENT_LABEL[env]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-sm text-(--text-secondary)">
        Khi xác nhận mã, bạn đồng ý thêm Ship Dễ làm nhân viên của cửa hàng GHN. Kết nối này chỉ để
        theo dõi.
      </p>
      {link.challenge && (
        <>
          <p id="ghn-otp-timing" className="text-sm">
            {link.remaining > 0 ? (
              `Mã gửi tới ${link.challenge.masked_phone}, còn ${link.remaining} giây.`
            ) : (
              <span role="status">Mã đã hết hạn. Hãy gửi lại mã.</span>
            )}
          </p>
          <label className="block text-sm font-semibold">
            Mã OTP
            <input
              ref={link.codeField}
              className="modern-input min-h-11"
              aria-describedby="ghn-otp-timing ghn-otp-format"
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              minLength={GHN_OTP_MIN_LENGTH}
              maxLength={GHN_OTP_MAX_LENGTH}
              pattern="[0-9]{4,8}"
              value={link.otp}
              disabled={link.pending || !link.mayVerify}
              onChange={(e) => link.setOtp(e.target.value)}
            />
          </label>
          <p id="ghn-otp-format" className="text-sm text-(--text-secondary)">
            Nhập mã gồm 4–8 chữ số.
          </p>
          <Button
            type="button"
            variant="secondary"
            className="min-h-11"
            disabled={link.pending || link.denied || link.cooldown > 0}
            onClick={() => void link.run('resend')}
          >
            {link.cooldown ? `Gửi lại sau ${link.cooldown} giây` : 'Gửi lại mã'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            disabled={link.pending || link.denied}
            onClick={link.edit}
          >
            Sửa thông tin
          </Button>
        </>
      )}
      {!link.challenge && link.cooldown > 0 && (
        <p className="text-sm">Có thể gửi lại sau {link.cooldown} giây.</p>
      )}
      <p className="text-sm text-(--text-secondary)">
        Để gỡ liên kết, chủ cửa hàng xoá nhân viên Ship Dễ trong trang quản lý nhân viên của GHN.
      </p>
    </div>
  );
}
