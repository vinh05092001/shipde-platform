import { EDIT_ROLE_OPTIONS, userRoleLabel } from './user-list-query';

/**
 * Roles the users API accepts on PATCH /users/{id} and POST /invitations (RoleEnum without
 * PLATFORM_ADMIN). FINANCE is a system permission set listed on /settings/roles, not a base role
 * the API can assign, so it is never offered here.
 */
export function isEditableRole(role: string | null | undefined): boolean {
  return EDIT_ROLE_OPTIONS.some((option) => option.value === role);
}

/**
 * The role the edit dialog starts from. A role outside the editable list (FINANCE, a legacy value)
 * is kept as is and shown read-only, so saving the dialog never sends a different role.
 */
export function initialEditRole(role: string | null | undefined): {
  role: string;
  readOnly: boolean;
} {
  if (isEditableRole(role)) return { role: role as string, readOnly: false };
  return { role: role ?? '', readOnly: true };
}

/** Only a real change to an editable role is sent; everything else omits `role`. */
export function roleToSend(currentRole: string, nextRole: string): string | undefined {
  if (nextRole === currentRole || !isEditableRole(nextRole)) return undefined;
  return nextRole;
}

export interface OwnerRemovalNotice {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
}

/**
 * A change that takes the OWNER role away needs an explicit second step. The self case says the
 * owner loses owner access as soon as the change is saved.
 */
export function ownerRemovalNotice(params: {
  currentRole: string;
  nextRole: string;
  isSelf: boolean;
  targetName?: string | null;
}): OwnerRemovalNotice | null {
  if (params.currentRole !== 'OWNER' || params.nextRole === 'OWNER') return null;
  const next = userRoleLabel(params.nextRole);
  if (params.isSelf) {
    return {
      title: 'Bạn sắp tự gỡ quyền Chủ shop của chính mình',
      body: `Sau khi lưu, tài khoản của bạn chuyển sang vai trò "${next}" và mất quyền Chủ shop ngay lập tức. Bạn sẽ không thể tự khôi phục; một Chủ shop khác phải cấp lại quyền cho bạn.`,
      confirmLabel: 'Tôi hiểu, gỡ quyền Chủ shop của tôi',
      cancelLabel: 'Giữ quyền Chủ shop',
    };
  }
  const name = params.targetName?.trim() || 'người dùng này';
  return {
    title: 'Xác nhận gỡ quyền Chủ shop',
    body: `${name} sẽ chuyển sang vai trò "${next}" và mất toàn bộ quyền Chủ shop ngay sau khi lưu.`,
    confirmLabel: 'Xác nhận gỡ quyền Chủ shop',
    cancelLabel: 'Giữ quyền Chủ shop',
  };
}
