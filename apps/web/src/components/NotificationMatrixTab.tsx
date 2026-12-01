'use client';

import React from 'react';
import Link from 'next/link';
import { Bell } from 'lucide-react';

/** Notification settings are personal (D3), so this tab only links to the real screens. */
export const NotificationMatrixTab: React.FC = () => (
  <section className="modern-card space-y-4 p-5" data-testid="shop-notifications">
    <h2 className="flex items-center gap-2 text-base font-bold">
      <Bell aria-hidden="true" className="h-5 w-5 text-(--primary)" />
      Thông báo
    </h2>
    <p className="text-sm text-(--text-secondary)">
      Mỗi thành viên tự chọn kênh nhận và thời gian gộp thông báo trong hồ sơ cá nhân. Không thể tắt
      hoàn toàn thông báo bảo mật, đơn tạo chưa rõ kết quả và hạn khiếu nại.
    </p>
    <div className="flex flex-wrap gap-2">
      <Link href="/settings/notifications" className="btn-primary">
        Mở trang Thông báo
      </Link>
      <Link href="/settings/profile" className="btn-secondary">
        Chọn cách nhận trong hồ sơ
      </Link>
    </div>
  </section>
);
