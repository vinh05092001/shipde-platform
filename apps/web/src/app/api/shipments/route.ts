import { NextRequest, NextResponse } from 'next/server';

/**
 * Retired prototype route. GET listed an unauthenticated in-memory shipment table with sample
 * people and waybills, and the FEAT-SRC-02 POS sync write mutated it with fabricated orders. Both
 * answer 410 without reading the request or touching any store. Orders live behind the
 * authenticated GET /api/v1/orders (/orders) and POST /api/v1/orders/ingestions (/orders/ingestions).
 */
function retired(_request: NextRequest) {
  const correlation_id = crypto.randomUUID();
  return NextResponse.json(
    {
      error: {
        code: 'ENDPOINT_RETIRED',
        message: 'Đường dẫn này đã ngừng hoạt động',
        retryable: false,
        next_action: 'Dùng trang Đơn hàng (/orders) hoặc Nhận đơn OMS/POS (/orders/ingestions)',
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
