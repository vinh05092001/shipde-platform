import { NotificationCenter } from '@/components/notifications/NotificationCenter';

export default function NotificationsPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Thông báo</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Đánh dấu đã đọc không có nghĩa là sự việc đã được xử lý.
        </p>
      </header>
      <NotificationCenter />
    </main>
  );
}
