// On-contract GET /me and GET /roles answers (OpenAPI GetMeResponse, RolesResponse) for the
// FEAT-EXC-02 access-check tests: every required field, plus the optional ones the API sends.
export const ME_BODY = {
  data: {
    id: '7d0f3b52-7f43-4d8f-9a5e-1c2b3d4e5f60',
    merchant_id: '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d',
    email: 'cskh@example.vn',
    email_usable: true,
    phone: null,
    full_name: 'CSKH',
    role: 'OPS_CSKH',
    status: 'ACTIVE',
    avatar_url: null,
    language: 'vi',
    timezone: 'Asia/Ho_Chi_Minh',
    default_warehouse_id: null,
    store_scopes: [],
    warehouse_scopes: [],
    custom_role_id: null,
    notification_preferences: {
      channels: { email: true, in_app: true, push: false },
      digest_window_minutes: 15,
      subscriptions: { delivery_fail: true, security_alerts: true },
    },
    merchant: { id: '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d', name: 'Shop' },
    created_at: '2026-11-01T08:00:00.000Z',
  },
  meta: { correlation_id: 'corr-me-ok' },
};

export const ROLE_ID = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';

/** One system role `OPS_CSKH` granting `codes`. */
export function rolesBody(codes: string[]) {
  return {
    data: {
      roles: [
        {
          id: ROLE_ID,
          code: 'OPS_CSKH',
          name: 'CSKH',
          description: null,
          is_system: true,
          merchant_id: null,
          permissions_count: codes.length,
          permissions: codes.map((code, i) => ({
            id: `5e6f7a8b-9c0d-4e1f-8a2b-${String(i).padStart(12, '0')}`,
            code,
            name: code,
            description: null,
            category: 'shipment',
          })),
          user_count: 1,
          created_at: '2026-11-01T08:00:00.000Z',
          updated_at: '2026-11-01T08:00:00.000Z',
        },
      ],
      can_manage_roles: false,
    },
    meta: { correlation_id: 'corr-roles-ok' },
  };
}
