import { DeliveryRecovery } from '@/components/notifications/DeliveryRecovery';

export default function NotificationDeliveriesPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Khôi phục email thông báo</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Đối chiếu từng email với nhà cung cấp trước khi xử lý. Thông báo trong ứng dụng không bị
          ảnh hưởng.
        </p>
      </header>
      <DeliveryRecovery />
    </main>
  );
}
