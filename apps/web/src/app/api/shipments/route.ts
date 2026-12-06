import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/server/db';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const search = searchParams.get('q')?.toLowerCase();
    const status = searchParams.get('status');
    const carrier = searchParams.get('carrier');

    let list = db.shipments;

    if (search) {
      list = list.filter(
        (s) =>
          s.tracking_code.toLowerCase().includes(search) ||
          s.order_code.toLowerCase().includes(search)
      );
    }
    if (status) {
      list = list.filter((s) => s.current_status === status);
    }
    if (carrier) {
      list = list.filter((s) => s.carrier_code === carrier);
    }

    return NextResponse.json({
      success: true,
      total: list.length,
      data: list,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/**
 * FEAT-SRC-02 dashboard handoff: the prototype POS sync write mutated an in-memory store with
 * fabricated Pancake orders. It is retired: POST answers 410 without reading the request body
 * or touching any store. Order ingestion lives behind POST /api/v1/orders/ingestions (/orders/ingestions).
 */
export function POST(_request: NextRequest) {
  const correlation_id = crypto.randomUUID();
  return NextResponse.json(
    {
      error: {
        code: 'ENDPOINT_RETIRED',
        message: 'Đường dẫn này đã ngừng hoạt động',
        retryable: false,
        next_action: 'Dùng trang Nhận đơn OMS/POS (/orders/ingestions) để nhận lô đơn',
      },
      meta: { correlation_id },
    },
    {
      status: 410,
      headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': correlation_id },
    }
  );
}
