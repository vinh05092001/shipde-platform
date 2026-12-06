import { NextResponse } from 'next/server';

/**
 * FEAT-COM-09: the prototype route read and wrote a global in-memory notification matrix and
 * digest window with no sign-in, shop or user scope. It is closed: every method answers 410
 * without reading the request or touching any store. Notifications live behind the
 * authenticated, recipient-scoped /api/v1/notifications, used by /settings/notifications.
 */
function retired() {
  const correlation_id = crypto.randomUUID();
  return NextResponse.json(
    {
      error: {
        code: 'ENDPOINT_RETIRED',
        message: 'Đường dẫn này đã ngừng hoạt động',
        retryable: false,
        next_action: 'Dùng trang Cài đặt > Thông báo (/settings/notifications) để xem thông báo',
      },
      meta: { correlation_id },
    },
    {
      status: 410,
      headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': correlation_id },
    }
  );
}

export const GET = retired;
export const POST = retired;
