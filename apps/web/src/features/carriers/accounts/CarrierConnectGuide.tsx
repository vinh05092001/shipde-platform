import type { ConnectCarrier, Environment } from './form';

const OPTIONS = [
  { code: 'GHN', label: 'GHN', enabled: true },
  { code: 'GHTK', label: 'GHTK', enabled: true },
  { code: 'VIETTEL_POST', label: 'Viettel Post', enabled: false },
  { code: 'JT', label: 'J&T Express', enabled: false },
] as const;

export function CarrierConnectGuide({
  carrier,
  environment,
  locked,
  onChange,
  onCatalog,
  showTokenHelp = true,
}: {
  carrier: ConnectCarrier;
  environment: Environment;
  locked: boolean;
  onChange: (carrier: ConnectCarrier) => void;
  onCatalog?: () => void;
  showTokenHelp?: boolean;
}) {
  return (
    <>
      <fieldset className="min-w-0 space-y-1">
        <legend className="text-sm font-semibold">Chọn hãng vận chuyển</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {OPTIONS.map(({ code, label, enabled }) => (
            <label
              key={code}
              className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1 text-sm has-checked:border-primary has-disabled:text-(--text-muted)"
            >
              <input
                type="radio"
                name="connect-carrier"
                checked={carrier === code}
                disabled={!enabled || locked}
                onChange={() => {
                  if (enabled) onChange(code);
                }}
              />
              <span>
                {label}
                {!enabled && <small className="block">Sắp có</small>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <section
        hidden={!showTokenHelp}
        className="space-y-1 rounded-lg bg-(--bg-stripe) p-3 text-sm"
        aria-label="Lấy token ở đâu"
      >
        <h3 className="font-semibold">Lấy token ở đâu?</h3>
        {environment === 'sandbox' ? (
          <p>
            Dùng token do {carrier} cấp cho môi trường thử nghiệm. Không dán token thực tế vào đây.
            {carrier === 'GHN' && (
              <>
                {' '}
                <a
                  className="underline"
                  href="https://developer.ghn.dev/vi/docs/token/get-token"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Hướng dẫn lấy token thử nghiệm GHN
                </a>
                .
              </>
            )}
          </p>
        ) : (
          <ol className="list-inside list-decimal space-y-1">
            {carrier === 'GHN' ? (
              <>
                <li>
                  <a
                    className="underline"
                    href="https://khachhang.ghn.vn/"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Mở GHN
                  </a>{' '}
                  và đăng nhập trên trang của GHN.
                </li>
                <li>Vào Tài khoản → Bảo mật → Token API &amp; IP tin cậy. Sao chép token API.</li>
                <li>Lấy mã cửa hàng muốn kết nối trong danh sách cửa hàng GHN.</li>
              </>
            ) : (
              <>
                <li>
                  <a
                    className="underline"
                    href="https://khachhang.giaohangtietkiem.vn/web/thong-tin-shop/cau-hinh-api"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Mở cấu hình API GHTK
                  </a>{' '}
                  và đăng nhập trên trang của GHTK.
                </li>
                <li>
                  Chọn hoặc tạo token API của cửa hàng rồi sao chép. Không cần nhập mã cửa hàng.
                </li>
              </>
            )}
          </ol>
        )}
        {carrier === 'GHN' && environment === 'production' && (
          <p>
            Nếu không thấy mục trên, xem{' '}
            <a
              className="underline"
              href="https://developer.ghn.vn/vi/docs/token/get-token"
              target="_blank"
              rel="noopener noreferrer"
            >
              hướng dẫn lấy token trên GHN Developer
            </a>
            .
          </p>
        )}
        <p>Chỉ dán token API vào ShipDe, không nhập mật khẩu của hãng.</p>
        {onCatalog && (
          <button type="button" className="min-h-11 text-left underline" onClick={onCatalog}>
            Xem {carrier} trong danh mục
          </button>
        )}
      </section>
    </>
  );
}
