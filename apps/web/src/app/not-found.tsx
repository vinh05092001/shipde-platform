import Link from 'next/link';

/** Shared 404. It shows nothing from the URL, so it cannot reveal whether a record exists. */
export default function NotFound() {
  return (
    <main className="mx-auto max-w-xl px-4 py-16" data-testid="state-not-found">
      <div className="modern-card space-y-3 p-6 text-center">
        <h1 className="text-xl font-bold">Không tìm thấy trang (404)</h1>
        <p className="text-sm text-(--text-secondary)">
          Trang này không tồn tại hoặc chưa được hỗ trợ.
        </p>
        <Link href="/settings/notifications" className="btn-primary">
          Về trang Thông báo
        </Link>
      </div>
    </main>
  );
}
