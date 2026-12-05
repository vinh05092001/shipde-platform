import { NextResponse } from 'next/server';

/**
 * FEAT-CAR-02 D8: the prototype route listed a global in-memory account table and simulated
 * connections and tier changes. It is closed: every method answers 410 without reading the
 * request or touching any store. Accounts live behind the authenticated /api/v1/carrier-accounts.
 */
function retired() {
  const correlation_id = crypto.randomUUID();
  return NextResponse.json(
    {
      error: {
        code: 'ENDPOINT_RETIRED',
        message: 'Đường dẫn này đã ngừng hoạt động',
        retryable: false,
        next_action: 'Dùng trang Cài đặt > Hãng vận chuyển để kết nối tài khoản',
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
