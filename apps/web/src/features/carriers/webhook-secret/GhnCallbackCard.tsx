'use client';

import React, { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { CarrierWebhookSecret } from './api';
import { deriveGhnAuthorization, ghnCallbackUrl } from './ghn-callback';
import { MASKED_SECRET_PLACEHOLDER } from './labels';

type Derivation =
  | { kind: 'loading' }
  | { kind: 'ready'; authorization: string }
  | { kind: 'failed' };

interface GhnCallbackCardProps {
  reveal: CarrierWebhookSecret;
  canUse: () => boolean;
}

export function GhnCallbackCard({ reveal, canUse }: GhnCallbackCardProps) {
  const titleId = useId();
  const { account_id, key_version, secret } = reveal;
  const url = ghnCallbackUrl(process.env.NEXT_PUBLIC_API_URL, account_id);
  const [open, setOpen] = useState(false);
  const [derived, setDerived] = useState<Derivation>({ kind: 'loading' });

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    void deriveGhnAuthorization(secret, key_version).then(
      (authorization) => {
        if (!cancelled) setDerived({ kind: 'ready', authorization });
      },
      () => {
        if (!cancelled) setDerived({ kind: 'failed' });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [key_version, secret, url]);

  return (
    <Card asChild>
      <section aria-labelledby={titleId}>
        <CardHeader>
          <CardTitle as="h3" id={titleId}>
            Cấu hình callback GHN
          </CardTitle>
        </CardHeader>
        <CardContent className="min-w-0 space-y-3 text-sm">
          <ol className="list-decimal space-y-1 pl-5 text-(--text-secondary)">
            <li>Trong cổng nhà phát triển GHN, mở Cấu hình webhook → Đơn hàng.</li>
            <li>Dán URL callback và thêm tên, giá trị tiêu đề xác thực bên dưới.</li>
            <li>Chọn Tạo đơn hàng và Cập nhật trạng thái đơn hàng rồi lưu.</li>
          </ol>
          <p className="font-medium text-(--status-warn-text)">
            Giữ kín giá trị xác thực như mật khẩu. Không dán khóa ký webhook vào GHN. Sau khi dán,
            hãy xóa giá trị xác thực khỏi khay nhớ tạm.
          </p>
          {!url ? (
            <p role="alert">Chưa có địa chỉ API công khai dùng HTTPS để cấu hình callback.</p>
          ) : derived.kind === 'loading' ? (
            <p role="status">Đang tạo giá trị xác thực…</p>
          ) : derived.kind === 'failed' ? (
            <p role="alert">
              Không thể tạo giá trị xác thực. Hãy mở Ship Dễ qua HTTPS bằng trình duyệt mới rồi thử
              lại.
            </p>
          ) : (
            <details onToggle={(event) => setOpen(event.currentTarget.open)}>
              <summary tabIndex={0} className="cursor-pointer font-semibold">
                Chi tiết kỹ thuật
              </summary>
              {open && (
                <CallbackValues url={url} authorization={derived.authorization} canUse={canUse} />
              )}
            </details>
          )}
        </CardContent>
      </section>
    </Card>
  );
}

function CallbackValues({
  url,
  authorization,
  canUse,
}: {
  url: string;
  authorization: string;
  canUse: () => boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const fields = [
    { label: 'URL callback', value: url, masked: true },
    { label: 'Tên tiêu đề', value: 'Authorization', masked: false },
    { label: 'Giá trị xác thực', value: authorization, masked: true },
  ];
  const copy = async (value: string) => {
    if (!canUse()) return;
    try {
      await navigator.clipboard.writeText(value);
      if (canUse()) setCopyStatus('Đã sao chép vào khay nhớ tạm.');
    } catch {
      if (canUse())
        setCopyStatus('Không thể sao chép tự động. Hãy hiện và chọn giá trị để sao chép.');
    }
  };

  return (
    <div className="mt-3 min-w-0 space-y-3">
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          if (canUse()) setVisible(!visible);
        }}
      >
        {visible ? 'Ẩn cấu hình callback' : 'Hiện cấu hình callback'}
      </Button>
      <dl className="space-y-2">
        {fields.map(({ label, value, masked }) => (
          <div key={label} className="rounded-lg border border-(--border-subtle) p-2">
            <dt className="font-medium">{label}</dt>
            <dd className="mt-1 flex min-w-0 flex-wrap items-start justify-between gap-2">
              <code className="min-w-0 break-all select-all text-xs">
                {visible || !masked ? value : MASKED_SECRET_PLACEHOLDER}
              </code>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Sao chép ${label}`}
                onClick={() => void copy(value)}
              >
                Sao chép
              </Button>
            </dd>
          </div>
        ))}
      </dl>
      <p role="status" className="text-(--text-secondary)">
        {copyStatus}
      </p>
    </div>
  );
}
