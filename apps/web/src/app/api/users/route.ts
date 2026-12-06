import { NextResponse } from 'next/server';

function retired() {
  const correlation_id = crypto.randomUUID();
  return NextResponse.json(
    {
      error: {
        code: 'ENDPOINT_RETIRED',
        message: 'Đường dẫn này đã ngừng hoạt động',
        retryable: false,
        next_action: 'Quản lý người dùng tại /settings/users và phiên đăng nhập tại /sessions',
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
