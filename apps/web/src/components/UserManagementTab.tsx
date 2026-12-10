'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  UserCheck,
  UserPlus,
  Trash2,
  Key,
  CheckCircle2,
  ShieldAlert,
  Store,
  Sliders,
  Check,
  RotateCcw,
  Building2,
  Filter,
  Mail,
  Phone,
  AlertCircle,
  RefreshCw,
  Loader2,
  Clock,
  UsersRound,
  Warehouse,
  X,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatusBadge, userStatusTone } from '@/components/ui/StatusBadge';

import { RoleItem, UserListItem } from '@shipde/contracts';
import { StaffScopePicker } from '@/app/settings/users/StaffScopePicker';
import { CustomRolePicker } from '@/app/settings/users/CustomRolePicker';
import { useAuth } from '@/context/AuthContext';
import { ShellPermissions } from '@/components/shell/AppShell';
import { Sheet } from '@/components/ui/sheet';
import { useDialogFocus } from '@/features/carriers/catalog/useDialogFocus';
import {
  DEFAULT_QUERY,
  EDIT_ROLE_OPTIONS,
  MAX_SEARCH_LENGTH,
  ROLE_FILTER_OPTIONS,
  STATUS_FILTER_OPTIONS,
  hasActiveUserFilters,
  isSearchTooLong,
  userRoleLabel,
  type UserRoleFilter,
  type UserStatusFilter,
} from '@/features/user-list/user-list-query';
import { SavedViews } from '@/features/saved-list-views/SavedViews';
import {
  userSavedViews,
  USER_COLUMN_LABELS,
  type UserColumn,
} from '@/features/user-list/user-saved-views';
import {
  customRolePatch,
  initialEditRole,
  ownerRemovalNotice,
  roleToSend,
  userUpdateError,
} from '@/features/user-list/user-role-change';
import { useUserList } from '@/features/user-list/useUserList';
import { UserListPager } from '@/features/user-list/UserListPager';
import {
  UserListErrorPanel,
  UserListForbiddenPanel,
} from '@/features/user-list/UserListStatePanels';
import { InviteUserModal } from './forms/InviteUserModal';
import { AdminMfaResetDialog } from './users/mfa-reset/AdminMfaResetDialog';
import { AdminMfaResetNotices } from './users/mfa-reset/AdminMfaResetNotices';
import { isUuid } from './users/mfa-reset/mfa-reset-command';
import { useAdminMfaReset } from './users/mfa-reset/useAdminMfaReset';
import { UserBulkStatusBar, UserBulkStatusDialog } from './users/bulk-status/UserBulkStatus';
import { useUserBulkStatus } from './users/bulk-status/useUserBulkStatus';
import { useLimitMessage } from '@/features/shop-entitlements/shop-entitlements';
import { LimitNotice } from '@/features/shop-entitlements/LimitNotice';

const USER_STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Hoạt động',
  SUSPENDED: 'Tạm ngưng',
  DISABLED: 'Vô hiệu hóa',
  PENDING_VERIFICATION: 'Chờ xác thực',
  INVITED: 'Đã mời',
};

// Available Stores in the system
export const INVITE_SUCCESS_TOAST = 'Đã gửi lời mời thành công';
export const INVITATIONS_EMPTY_STATE_TEXT = 'Chưa có lời mời nào đang chờ xử lý';
export const INVITATIONS_FORBIDDEN_TEXT = '403 — Không Có Quyền Truy Cập';
export const INVITATIONS_RETRY_LABEL = 'Thử lại';

const DEFAULT_USER_COLUMNS = [
  'identity',
  'role',
  'store_scopes',
  'warehouse_scopes',
  'carrier_account_scopes',
  'last_active_at',
  'status',
] as const;
const USER_TABLE_LABELS = { identity: 'Nhân Viên / Email', ...USER_COLUMN_LABELS };
const USER_COLUMN_DATE = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'medium',
  timeZone: 'Asia/Ho_Chi_Minh',
});

export const USERS_EMPTY_STATE_TEXT = 'Chưa có nhân viên nào trong cửa hàng';
export const USERS_FORBIDDEN_TEXT = '403 — Không Có Quyền Truy Cập';
export const USERS_RETRY_LABEL = 'Thử lại';
export const USERS_SCOPE_SUCCESS_TOAST = 'Đã cập nhật phạm vi quyền hạn thành công';
export const USER_SUSPEND_SUCCESS_TOAST = 'Đã tạm dừng người dùng thành công';
export const USER_ACTIVATE_SUCCESS_TOAST = 'Đã kích hoạt lại người dùng thành công';
export const USER_DEACTIVATE_SUCCESS_TOAST = 'Đã vô hiệu hóa tài khoản người dùng thành công';
export const USER_UPDATE_SUCCESS_TOAST =
  'Đã cập nhật thông tin và phân quyền người dùng thành công';

export function isManageUsersForbidden(userRole?: string | null): boolean {
  if (!userRole) return true;
  return userRole !== 'OWNER' && userRole !== 'OPS_CSKH';
}

export type UsersUIState = 'forbidden' | 'error' | 'loading' | 'empty' | 'ready';

export function resolveUsersUIState(params: {
  isForbidden: boolean;
  error: string | null;
  loading: boolean;
  itemCount: number;
}): UsersUIState {
  if (params.isForbidden) return 'forbidden';
  if (params.error) return 'error';
  if (params.loading) return 'loading';
  if (params.itemCount === 0) return 'empty';
  return 'ready';
}

export function shouldDisplayUsersEmptyState(params: {
  error: string | null;
  loading: boolean;
  itemCount: number;
}): boolean {
  return !params.error && !params.loading && params.itemCount === 0;
}

export type InvitationsUIState = 'forbidden' | 'error' | 'loading' | 'empty' | 'ready';

export function resolveInvitationsUIState(params: {
  isForbidden: boolean;
  error: string | null;
  loading: boolean;
  itemCount: number;
}): InvitationsUIState {
  if (params.isForbidden) return 'forbidden';
  if (params.error) return 'error';
  if (params.loading) return 'loading';
  if (params.itemCount === 0) return 'empty';
  return 'ready';
}

/**
 * Empty state contract helper (Round 11 Finding 3 / SCR-USR-01):
 * Never show empty copy during an outage or error; empty state is only shown
 * when the request succeeded with zero rows.
 */
export function shouldDisplayInvitationsEmptyState(params: {
  error: string | null;
  loading: boolean;
  itemCount: number;
}): boolean {
  return !params.error && !params.loading && params.itemCount === 0;
}

// User with Store Scoping & Custom Overrides
export function formatStoreScopeLabel(storeScopes?: string[] | null): string {
  if (storeScopes && storeScopes.length > 0) {
    return storeScopes.join(', ');
  }
  return 'không gán phạm vi';
}

export function isInvitationResendable(status: string, consumedAt?: string | null): boolean {
  if (consumedAt) return false;
  const s = status.toUpperCase();
  return s === 'PENDING' || s === 'EXPIRED';
}

export interface UserWithStores {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  role: string;
  custom_role_id?: string | null;
  custom_role?: { id: string; name: string } | null;
  assigned_stores: string[]; // ['*'] for all, or store IDs ['store_01', 'store_02']
  store_scopes?: string[];
  warehouse_scopes?: string[];
  carrier_account_scopes?: string[];
  custom_permissions?: { [key: string]: boolean };
  status: string;
  last_login?: string;
  last_active_at?: string | null;
  created_at: string;
}

/**
 * Maps canonical API error response (fields/details) onto field-error-* dictionary.
 * Supports canonical error.fields from validateScopeArray/validateCarrierAccountScopes,
 * as well as legacy/fallback details/fields formats.
 */
export function mapCanonicalFieldErrors(
  errorData: any,
  fallbackMessage = 'Không thể lưu thay đổi người dùng. Vui lòng thử lại.'
): Record<string, string> {
  const fields =
    errorData?.error?.fields ||
    errorData?.fields ||
    errorData?.error?.details ||
    errorData?.details;

  if (!Array.isArray(fields)) return {};

  const map: Record<string, string> = {};
  for (const d of fields) {
    if (typeof d?.field === 'string') {
      const baseField = d.field.replace(/\[\d+\]$/, '');
      const msg =
        d.code === 'INVALID_CARRIER_ACCOUNT'
          ? 'Hãy chọn tài khoản vận chuyển thuộc cửa hàng.'
          : d.code === 'INVALID_CHARACTERS'
            ? 'Mã phạm vi chứa ký tự không hợp lệ. Hãy kiểm tra lại.'
            : fallbackMessage;
      map[baseField] = msg;
      map[d.field] = msg;
      if (baseField === 'carrier_account_scopes') {
        map['carrier_scopes'] = msg;
      } else if (baseField === 'carrier_scopes') {
        map['carrier_account_scopes'] = msg;
      }
    }
  }
  return map;
}

export interface UserManagementTabProps {
  initialUsers?: (UserListItem | UserWithStores)[];
  initialLoading?: boolean;
  initialError?: string | null;
  initialForbidden?: boolean;
  initialEditingUser?: (UserListItem | UserWithStores) | null;
  initialToastMessage?: string | null;
  initialScopeError?: string | null;
  initialScopeLoading?: boolean;
  initialScopeErrorBody?: any;
  initialFieldErrors?: Record<string, string>;
  initialActiveSubTab?: 'members' | 'invitations';
  initialSubTab?: 'members' | 'invitations';
  /** Extra header actions rendered before the invitation action (e.g. the user export launcher). */
  headerActions?: React.ReactNode;
}

export const UserManagementTab: React.FC<UserManagementTabProps> = (props = {}) => {
  const { token, user, logout } = useAuth();
  // FEAT-AUTH-05 B2: admin reset of another user's lost MFA factor (BR-AUTH-19).
  const mfaReset = useAdminMfaReset(token, logout);
  const [activeSubTab, setActiveSubTab] = useState<'members' | 'invitations'>(
    props.initialActiveSubTab ?? props.initialSubTab ?? 'members'
  );
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  // FEAT-ADM-06: active users plus pending invitations reached the shop limit.
  const limitMsg = useLimitMessage('max_active_users');
  const [toastMessage, setToastMessage] = useState<string | null>(
    props.initialToastMessage ?? null
  );

  // Invitations state (FEAT-USR-01)
  const [invitations, setInvitations] = useState<any[]>([]);
  const [invitationsLoading, setInvitationsLoading] = useState(false);
  const [invitationsError, setInvitationsError] = useState<string | null>(null);
  const [invitationsStatusFilter, setInvitationsStatusFilter] = useState<string>('ALL');
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [cancelInviteId, setCancelInviteId] = useState<string | null>(null);

  const shellPermissions = React.useContext(ShellPermissions);
  const isForbidden =
    props.initialForbidden !== undefined
      ? props.initialForbidden
      : shellPermissions && shellPermissions.length > 0
        ? !shellPermissions.includes('iam:manage_users')
        : user
          ? isManageUsersForbidden(user.role)
          : false;

  // Pending invitations for the tab badge, loaded up front (one row, total only). null = unknown,
  // so the badge stays hidden instead of showing a misleading 0.
  const [pendingInviteCount, setPendingInviteCount] = useState<number | null>(null);
  const canLoadInviteCount = !isForbidden && Boolean(token) && props.initialUsers === undefined;
  const fetchPendingInviteCount = useCallback(async () => {
    if (!canLoadInviteCount) return;
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const url = new URL(`${apiBase}/api/v1/invitations`);
      url.searchParams.set('status', 'PENDING');
      url.searchParams.set('limit', '1');
      const res = await fetch(url.toString(), {
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!res.ok) return;
      const body = await res.json();
      const total = body?.meta?.total;
      setPendingInviteCount(typeof total === 'number' && total >= 0 ? total : null);
    } catch {
      // The badge is optional: keep it hidden when the count cannot be read.
    }
  }, [canLoadInviteCount, token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Client-side pending invitation count fetch
    void fetchPendingInviteCount();
  }, [fetchPendingInviteCount]);

  const fetchInvitations = useCallback(async () => {
    if (isForbidden) return;
    setInvitationsLoading(true);
    setInvitationsError(null);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const url = new URL(`${apiBase}/api/v1/invitations`);
      if (invitationsStatusFilter !== 'ALL') {
        url.searchParams.set('status', invitationsStatusFilter);
      }
      const res = await fetch(url.toString(), {
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Không thể tải danh sách lời mời');
      }
      setInvitations(data.data || []);
      void fetchPendingInviteCount();
    } catch (err: any) {
      setInvitationsError(err.message || 'Lỗi kết nối khi tải lời mời');
    } finally {
      setInvitationsLoading(false);
    }
  }, [token, invitationsStatusFilter, isForbidden, fetchPendingInviteCount]);

  useEffect(() => {
    if (activeSubTab === 'invitations') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Client-side invitations list initial fetch
      void fetchInvitations();
    }
  }, [activeSubTab, fetchInvitations]);

  const handleResendInvite = async (inviteId: string) => {
    setActionLoadingId(inviteId);
    setInvitationsError(null);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await fetch(`${apiBase}/api/v1/invitations/${inviteId}/resend`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Không thể gửi lại lời mời');
      }
      setToastMessage('Đã cấp lại lời mời thành công và gia hạn 7 ngày');
      void fetchInvitations();
    } catch (err: any) {
      setInvitationsError(err.message || 'Thao tác gửi lại lời mời thất bại. Vui lòng thử lại.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleCancelInvite = async (inviteId: string) => {
    setActionLoadingId(inviteId);
    setInvitationsError(null);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await fetch(`${apiBase}/api/v1/invitations/${inviteId}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Không thể hủy lời mời');
      }
      setToastMessage('Đã hủy lời mời thành công');
      void fetchInvitations();
    } catch (err: any) {
      setInvitationsError(err.message || 'Thao tác hủy lời mời thất bại. Vui lòng thử lại.');
    } finally {
      setActionLoadingId(null);
    }
  };

  // Users list state (FEAT-USR-02 fixture props + FEAT-COM-02 B4 server-paged query)
  const isFixtureMode = props.initialUsers !== undefined;
  const [fixtureUsers] = useState<UserListItem[]>(() => {
    if (!props.initialUsers) return [];
    return (props.initialUsers as any[]).map((u) => ({
      ...u,
      store_scopes: u.store_scopes || u.assigned_stores || [],
      warehouse_scopes: u.warehouse_scopes || [],
      carrier_account_scopes: u.carrier_account_scopes || [],
    })) as UserListItem[];
  });
  const [searchInput, setSearchInput] = useState<string>('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [showSearchHint, setShowSearchHint] = useState(false);

  // Modal edit user state
  const [editingUser, setEditingUser] = useState<any | null>(props.initialEditingUser ?? null);
  const [editFullName, setEditFullName] = useState<string>(
    props.initialEditingUser?.full_name || ''
  );
  const [editRole, setEditRole] = useState<string>(
    () => initialEditRole(props.initialEditingUser?.role).role
  );
  const [customRoleDraft, setCustomRoleDraft] = useState<{
    token: string;
    id: string | null;
  } | null>(null);
  const currentCustomId = editingUser?.custom_role_id ?? editingUser?.custom_role?.id ?? null;
  const selectedCustomId =
    customRoleDraft && customRoleDraft.token === token ? customRoleDraft.id : currentCustomId;
  // Second step before a save that takes the OWNER role away (self or another owner).
  const [confirmOwnerRemoval, setConfirmOwnerRemoval] = useState(false);
  const [editStoreScopes, setEditStoreScopes] = useState<string[]>(
    (props.initialEditingUser as any)?.store_scopes ||
      (props.initialEditingUser as any)?.assigned_stores ||
      []
  );
  const [editWarehouseScopes, setEditWarehouseScopes] = useState<string[]>(
    props.initialEditingUser?.warehouse_scopes || []
  );
  const [editCarrierScopes, setEditCarrierScopes] = useState<string[]>(
    (props.initialEditingUser as any)?.carrier_account_scopes || []
  );
  const [editError, setEditError] = useState<string | null>(null);
  const [scopeSaveError, setScopeSaveError] = useState<string | null>(
    props.initialScopeError ??
      (props.initialScopeErrorBody
        ? userUpdateError(props.initialScopeErrorBody.error?.code)
        : null)
  );
  const [scopeSaveLoading, setScopeSaveLoading] = useState<boolean>(
    props.initialScopeLoading ?? false
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>(() => {
    if (props.initialFieldErrors) return props.initialFieldErrors;
    if (props.initialScopeErrorBody) {
      return mapCanonicalFieldErrors(props.initialScopeErrorBody);
    }
    return {};
  });

  // Modal suspend user state
  const [suspendingUser, setSuspendingUser] = useState<UserListItem | null>(null);
  const [suspensionReason, setSuspensionReason] = useState<string>('');
  const [suspensionError, setSuspensionError] = useState<string | null>(null);

  // Modal activate user state
  const [activatingUser, setActivatingUser] = useState<UserListItem | null>(null);

  // Modal deactivate user state
  const [deactivatingUser, setDeactivatingUser] = useState<UserListItem | null>(null);
  // Confirm dialogs keep focus inside, close on Escape and return focus to the row action.
  const suspendDialogRef = useDialogFocus(!!suspendingUser, () => setSuspendingUser(null));
  const activateDialogRef = useDialogFocus(!!activatingUser, () => setActivatingUser(null));
  const deactivateDialogRef = useDialogFocus(!!deactivatingUser, () => setDeactivatingUser(null));
  const [deactivationReason, setDeactivationReason] = useState<string>('');

  const [mutationLoading, setMutationLoading] = useState<boolean>(false);

  const bulkClearRef = useRef<() => void>(() => {});
  const closeUserModals = useCallback(() => {
    setEditingUser(null);
    setSuspendingUser(null);
    setActivatingUser(null);
    setDeactivatingUser(null);
  }, []);

  const usersList = useUserList({
    enabled: !isFixtureMode && activeSubTab === 'members' && !isForbidden,
    onQueryChange: () => bulkClearRef.current(),
    onForbidden: closeUserModals,
  });

  const refreshUsers = useCallback(
    (afterWrite = false) => {
      if (isFixtureMode) return;
      usersList.reload(afterWrite);
    },
    [isFixtureMode, usersList]
  );

  // FEAT-COM-03 B1: bulk activate and suspend, offered only with iam:manage_users from /me + /roles
  // and only where this tab shows the list at all (its own login-role gate predates B1).
  const bulk = useUserBulkStatus(token, logout, () => refreshUsers(true));
  useEffect(() => {
    bulkClearRef.current = bulk.clear;
  });

  const isUsersForbidden = isForbidden || (!isFixtureMode && usersList.view.kind === 'forbidden');
  const users: UserListItem[] = isFixtureMode
    ? fixtureUsers
    : usersList.view.kind === 'ready'
      ? usersList.view.page.rows
      : [];
  const serverTotal: number | null = isFixtureMode
    ? fixtureUsers.length
    : usersList.view.kind === 'ready'
      ? usersList.view.page.total
      : null;
  const usersLoading = isFixtureMode
    ? Boolean(props.initialLoading)
    : usersList.view.kind === 'loading';
  const fixtureUsersError = isFixtureMode ? props.initialError || null : null;
  const serverUsersError =
    !isFixtureMode && usersList.view.kind === 'error' ? usersList.view : null;

  const [display, setDisplay] = useState<{ token: string; columns: UserColumn[] } | null>(null);
  const customColumns = display && display.token === token ? display.columns : null;
  const tableColumns = customColumns ?? DEFAULT_USER_COLUMNS;
  const showRoleWithIdentity =
    tableColumns.some((column) => column === 'identity') && tableColumns.includes('role');
  const roleColumnClass = showRoleWithIdentity ? 'hidden 2xl:table-cell' : '';
  const changeColumns = (columns: UserColumn[] | null) =>
    setDisplay(columns && token ? { token, columns } : null);

  const bulkOn = bulk.enabled && !isUsersForbidden;
  const bulkTargets = users
    .filter((u) => isUuid(u.id))
    .map((u) => ({ id: u.id, name: String(u.full_name || u.email || u.id) }));
  const allBulkSelected =
    bulkTargets.length > 0 && bulkTargets.every((t) => bulk.selected.includes(t.id));

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isFixtureMode || isUsersForbidden) return;
    setShowSearchHint(false);
    if (isSearchTooLong(searchInput)) {
      setSearchError(`Từ khóa tìm kiếm tối đa ${MAX_SEARCH_LENGTH} ký tự.`);
      return;
    }
    setSearchError(null);
    const trimmed = searchInput.trim();
    if (!trimmed && !usersList.query.search) {
      setShowSearchHint(true);
      return;
    }
    if (trimmed !== usersList.query.search) {
      usersList.setQuery({ search: trimmed });
    }
  };

  const handleClearSearch = () => {
    setSearchInput('');
    setSearchError(null);
    setShowSearchHint(false);
    if (!isFixtureMode && usersList.query.search !== '') {
      usersList.setQuery({ search: '' });
    }
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setSearchError(null);
    setShowSearchHint(false);
    if (!isFixtureMode) {
      usersList.setQuery({
        role: DEFAULT_QUERY.role,
        status: DEFAULT_QUERY.status,
        search: DEFAULT_QUERY.search,
      });
    }
  };

  const handleOpenEdit = (u: any) => {
    // A role outside the editable list (e.g. FINANCE) stays as is and is never sent on save.
    setEditingUser(u);
    setEditFullName(u.full_name || '');
    setEditRole(initialEditRole(u.role).role);
    setCustomRoleDraft(null);
    setConfirmOwnerRemoval(false);
    setEditStoreScopes(u.store_scopes || u.assigned_stores || []);
    setEditWarehouseScopes(u.warehouse_scopes || []);
    setEditCarrierScopes(u.carrier_account_scopes || []);
    setEditError(null);
    setScopeSaveError(null);
    setFieldErrors({});
  };

  const handleSaveUserPermissions = async (
    e: React.SyntheticEvent,
    ownerRemovalConfirmed = false
  ) => {
    e.preventDefault();
    if (!editingUser || isUsersForbidden || mutationLoading || scopeSaveLoading) return;

    if (!editFullName || editFullName.trim().length === 0) {
      setEditError('Họ và tên không được để trống');
      setFieldErrors({ full_name: 'Họ và tên không được để trống' });
      return;
    }

    const removesOwner = ownerRemovalNotice({
      currentRole: String(editingUser.role),
      nextRole: editRole,
      isSelf: editingUser.id === user?.id,
    });
    if (removesOwner && !ownerRemovalConfirmed) {
      setConfirmOwnerRemoval(true);
      return;
    }
    setConfirmOwnerRemoval(false);
    const nextRole = roleToSend(String(editingUser.role), editRole);
    const customPatch = customRolePatch(currentCustomId, selectedCustomId);

    setMutationLoading(true);
    setScopeSaveLoading(true);
    setEditError(null);
    setScopeSaveError(null);
    setFieldErrors({});

    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

      const headers = {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      };
      const scopes = {
        store_scopes: editStoreScopes,
        warehouse_scopes: editWarehouseScopes,
        carrier_account_scopes: editCarrierScopes,
      };
      // For a custom grant, omitted scopes are read from the locked user on the server.
      const changedScopes = Object.fromEntries(
        Object.entries(scopes).filter(([key, values]) => {
          const original: string[] =
            editingUser[key] ?? (key === 'store_scopes' ? editingUser.assigned_stores : null) ?? [];
          return original.length !== values.length || original.some((id) => !values.includes(id));
        })
      );
      // A custom grant checks the resulting scopes in the same transaction.
      if (customPatch.custom_role_id === undefined) {
        const scopesRes = await fetch(`${apiBase}/api/v1/users/${editingUser.id}/scopes`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(scopes),
        });
        if (!scopesRes.ok) {
          const errorData = await scopesRes.json().catch(() => null);
          const msg = userUpdateError(errorData?.error?.code);
          setScopeSaveError(msg);
          setFieldErrors(mapCanonicalFieldErrors(errorData, msg));
          return;
        }
      }

      const userRes = await fetch(`${apiBase}/api/v1/users/${editingUser.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          full_name: editFullName.trim(),
          ...(nextRole !== undefined && { role: nextRole }),
          ...customPatch,
          ...(customPatch.custom_role_id === undefined ? scopes : changedScopes),
        }),
      });

      if (!userRes.ok) {
        const errorData = await userRes.json().catch(() => ({}));
        const msg = userUpdateError(errorData?.error?.code);
        setEditError(msg);
        const map = mapCanonicalFieldErrors(errorData, msg);
        if (Object.keys(map).length > 0) {
          setFieldErrors(map);
        }
        return;
      }

      // Success toast only after 200 OK
      setToastMessage(
        customPatch.custom_role_id === undefined
          ? USERS_SCOPE_SUCCESS_TOAST
          : USER_UPDATE_SUCCESS_TOAST
      );
      setEditingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch {
      setEditError('Chưa xác nhận được kết quả lưu. Hãy tải lại danh sách người dùng để kiểm tra.');
    } finally {
      setMutationLoading(false);
      setScopeSaveLoading(false);
    }
  };

  const handleOpenSuspend = (u: UserListItem) => {
    setSuspendingUser(u);
    setSuspensionReason('');
    setSuspensionError(null);
  };

  const handleConfirmSuspend = async () => {
    if (!suspendingUser) return;
    if (!suspensionReason || suspensionReason.trim().length === 0) {
      setSuspensionError('Lý do tạm dừng không được để trống');
      return;
    }

    setMutationLoading(true);
    setSuspensionError(null);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await fetch(`${apiBase}/api/v1/users/${suspendingUser.id}/suspend`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          reason: suspensionReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Không thể tạm dừng người dùng');
      }
      setToastMessage(USER_SUSPEND_SUCCESS_TOAST);
      setSuspendingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err: any) {
      setSuspensionError(err.message || 'Lỗi khi tạm dừng người dùng');
    } finally {
      setMutationLoading(false);
    }
  };

  const handleOpenActivate = (u: UserListItem) => {
    setActivatingUser(u);
  };

  const handleConfirmActivate = async () => {
    if (!activatingUser) return;
    setMutationLoading(true);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await fetch(`${apiBase}/api/v1/users/${activatingUser.id}/activate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Không thể kích hoạt lại người dùng');
      }
      setToastMessage(USER_ACTIVATE_SUCCESS_TOAST);
      setActivatingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err: any) {
      setToastMessage(err.message || 'Lỗi khi kích hoạt lại người dùng');
      setTimeout(() => setToastMessage(null), 5000);
    } finally {
      setMutationLoading(false);
    }
  };

  const handleOpenDeactivate = (u: UserListItem) => {
    setDeactivatingUser(u);
    setDeactivationReason('');
  };

  const handleConfirmDeactivate = async () => {
    if (!deactivatingUser) return;
    setMutationLoading(true);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await fetch(`${apiBase}/api/v1/users/${deactivatingUser.id}/deactivate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          reason: deactivationReason.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Không thể vô hiệu hóa tài khoản');
      }
      setToastMessage(USER_DEACTIVATE_SUCCESS_TOAST);
      setDeactivatingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err: any) {
      setToastMessage(err.message || 'Lỗi khi vô hiệu hóa tài khoản');
      setTimeout(() => setToastMessage(null), 5000);
    } finally {
      setMutationLoading(false);
    }
  };

  return (
    <div className="w-full space-y-5">
      {/* Toast Feedback */}
      {toastMessage && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl text-xs font-semibold flex items-center justify-between shadow-sm animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{toastMessage}</span>
          </div>
          <button
            type="button"
            aria-label="Đóng thông báo"
            onClick={() => setToastMessage(null)}
            className="font-bold text-slate-500 hover:text-slate-800"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Header Bar (FEAT-COM-11 design foundation) */}
      <PageHeader
        icon={UsersRound}
        title="Nhân viên"
        description="Mời nhân viên, gán vai trò và phạm vi kho, chi nhánh mà họ được làm việc."
        secondaryActions={isUsersForbidden ? undefined : props.headerActions}
        primaryAction={
          isUsersForbidden ? undefined : (
            <button
              type="button"
              onClick={() => setIsInviteOpen(true)}
              disabled={!!limitMsg}
              aria-describedby={limitMsg ? 'shop-limit-max_active_users' : undefined}
              className="btn-primary"
            >
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              <span>+ Mời Thành Viên Mới</span>
            </button>
          )
        }
      />
      <LimitNotice limitKey="max_active_users" message={limitMsg} />

      {/* Sub-tab navigation: WAI-ARIA tabs with roving focus and arrow keys */}
      <div
        role="tablist"
        aria-label="Nhân viên và lời mời"
        className="flex border-b border-(--border-strong) gap-2 overflow-x-auto"
        onKeyDown={(event) => {
          const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const at = tabs.indexOf(event.target as HTMLButtonElement);
          if (at < 0) return;
          const next =
            event.key === 'ArrowRight'
              ? (at + 1) % tabs.length
              : event.key === 'ArrowLeft'
                ? (at - 1 + tabs.length) % tabs.length
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? tabs.length - 1
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          tabs[next].focus();
          tabs[next].click();
        }}
      >
        {[
          {
            id: 'members',
            label: 'Nhân viên',
            icon: UserCheck,
            count: serverTotal ?? undefined,
          },
          {
            id: 'invitations',
            label: 'Lời mời',
            icon: Mail,
            count: pendingInviteCount ?? undefined,
          },
        ]
          // A caller without staff management sees no invitations tab (denied state).
          .filter((tab) => tab.id !== 'invitations' || !isUsersForbidden)
          .map((tab) => {
            const Icon = tab.icon;
            const isActive = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`users-tab-${tab.id}`}
                aria-selected={isActive}
                aria-controls={`users-panel-${tab.id}`}
                tabIndex={isActive ? 0 : -1}
                onClick={() => setActiveSubTab(tab.id as any)}
                className={`console-label px-4 py-2.5 border-b-2 flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 rounded-t-lg ${
                  isActive
                    ? 'border-(--primary) text-(--surface-brand-text) bg-(--surface-brand)'
                    : 'border-transparent text-(--text-secondary) hover:text-(--text-primary) hover:bg-(--bg-hover)'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span
                    className={`text-xs px-1.5 rounded-full font-semibold tabular-nums ${isActive ? 'bg-(--primary) text-white' : 'bg-(--bg-subtle) text-(--text-secondary)'}`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
      </div>

      {/* SUBTAB 1: MEMBERS & STORE SCOPING */}
      {activeSubTab === 'members' && (
        <div
          className="space-y-4"
          role="tabpanel"
          id="users-panel-members"
          aria-labelledby="users-tab-members"
        >
          <AdminMfaResetNotices reset={mfaReset} />
          {!isUsersForbidden && <UserBulkStatusBar bulk={bulk} users={bulkTargets} />}
          {!isFixtureMode && !isUsersForbidden && token && (
            <SavedViews
              key={token}
              config={userSavedViews}
              token={token}
              query={usersList.query}
              columns={customColumns}
              onColumnsChange={changeColumns}
              onApply={(view) => {
                changeColumns(view.columns);
                setSearchInput(view.query.search);
                setSearchError(null);
                setShowSearchHint(false);
                usersList.setQuery(view.query);
              }}
              onSessionExpired={logout}
            />
          )}
          {/* Search, Filter and Actions Toolbar */}
          {!isUsersForbidden && (
            <div className="section-card p-4 space-y-2">
              <div className="flex flex-wrap gap-3 items-center justify-between">
                <div className="flex flex-wrap items-center gap-2 flex-1">
                  <form
                    onSubmit={handleSearchSubmit}
                    className="flex flex-wrap items-center gap-1.5 flex-1 min-w-52 max-w-md"
                  >
                    <div className="relative flex-1 min-w-44">
                      <input
                        type="text"
                        aria-label="Tìm kiếm người dùng theo tên, email hoặc số điện thoại"
                        placeholder="Tìm kiếm theo tên, email, sđt..."
                        value={searchInput}
                        aria-invalid={searchError ? true : undefined}
                        aria-describedby={
                          searchError
                            ? 'user-search-error'
                            : showSearchHint
                              ? 'user-search-hint'
                              : undefined
                        }
                        onChange={(e) => {
                          const next = e.target.value;
                          setSearchInput(next);
                          setShowSearchHint(false);
                          if (searchError && !isSearchTooLong(next)) {
                            setSearchError(null);
                          }
                        }}
                        className="modern-input w-full pl-8 pr-3 py-1.5 text-xs"
                        data-testid="user-search-input"
                      />
                      <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                    </div>
                    <button
                      type="submit"
                      className="btn-secondary text-xs py-1.5 px-3"
                      data-testid="user-search-submit"
                    >
                      Tìm
                    </button>
                    {(searchInput.length > 0 || usersList.query.search.length > 0) && (
                      <button
                        type="button"
                        onClick={handleClearSearch}
                        className="btn-secondary text-xs py-1.5 px-2.5"
                        data-testid="user-search-clear"
                      >
                        Xóa
                      </button>
                    )}
                  </form>

                  <select
                    aria-label="Lọc theo vai trò"
                    value={usersList.query.role}
                    onChange={(e) => {
                      if (!isFixtureMode) {
                        usersList.setQuery({ role: e.target.value as UserRoleFilter });
                      }
                    }}
                    className="modern-input w-full sm:w-auto text-xs py-1.5 font-medium"
                    data-testid="user-role-filter"
                  >
                    {ROLE_FILTER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Lọc theo trạng thái"
                    value={usersList.query.status}
                    onChange={(e) => {
                      if (!isFixtureMode) {
                        usersList.setQuery({ status: e.target.value as UserStatusFilter });
                      }
                    }}
                    className="modern-input w-full sm:w-auto text-xs py-1.5 font-medium"
                    data-testid="user-status-filter"
                  >
                    {STATUS_FILTER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => refreshUsers(false)}
                    disabled={usersLoading}
                    className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5"
                    data-testid="user-refresh-btn"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${usersLoading ? 'animate-spin' : ''}`} />
                    <span>Làm mới</span>
                  </button>
                </div>

                <div className="text-xs text-slate-600 font-medium tabular-nums">
                  Tổng số{' '}
                  <strong data-testid="user-count">
                    {serverTotal !== null ? serverTotal : '—'}
                  </strong>{' '}
                  nhân sự trong hệ thống
                </div>
              </div>
              <p
                id="user-search-hint"
                role="status"
                data-testid="user-search-hint"
                className={showSearchHint ? 'text-xs text-(--text-secondary)' : 'sr-only'}
              >
                {showSearchHint ? 'Nhập tên, email hoặc số điện thoại để tìm.' : null}
              </p>
              {searchError && (
                <p
                  id="user-search-error"
                  role="alert"
                  data-testid="user-search-error"
                  className="text-xs text-rose-600 font-medium"
                >
                  {searchError}
                </p>
              )}
            </div>
          )}

          {/* Forbidden State */}
          {isUsersForbidden ? (
            !isFixtureMode && usersList.view.kind === 'forbidden' ? (
              <UserListForbiddenPanel
                heading={USERS_FORBIDDEN_TEXT}
                correlationId={usersList.view.correlationId}
                saved={usersList.view.saved}
              />
            ) : (
              <div
                className="p-8 text-center bg-amber-50/60 border border-amber-200 rounded-2xl space-y-2 animate-in fade-in"
                data-testid="users-forbidden-callout"
              >
                <div data-testid="users-forbidden-state">
                  <ShieldAlert className="w-10 h-10 text-amber-600 mx-auto" />
                  <h4
                    className="font-bold text-sm text-slate-800"
                    title="Cần quyền iam:manage_users"
                  >
                    {USERS_FORBIDDEN_TEXT}
                  </h4>
                </div>
              </div>
            )
          ) : mfaReset.signedOut ? null : serverUsersError ? (
            <UserListErrorPanel
              reason={serverUsersError.reason}
              correlationId={serverUsersError.correlationId}
              saved={serverUsersError.saved}
              onRetry={() => refreshUsers(false)}
              onSignOut={logout}
            />
          ) : fixtureUsersError ? (
            /* Fixture Error State with persistent retry banner */
            <div
              role="alert"
              className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center justify-between"
              data-testid="users-error-banner"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{fixtureUsersError}</span>
              </div>
              <button
                type="button"
                data-testid="users-retry-button"
                onClick={() => refreshUsers(false)}
                className="btn-secondary text-xs py-1 px-3 bg-white hover:bg-slate-50"
              >
                {USERS_RETRY_LABEL}
              </button>
            </div>
          ) : usersLoading ? (
            /* Loading Skeleton State */
            <div
              role="status"
              className="modern-card p-6 space-y-3"
              data-testid="users-loading-skeleton"
            >
              <p className="text-xs text-slate-500">Đang tải danh sách người dùng…</p>
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : users.length === 0 ? (
            /* Empty State */
            <div className="modern-card console-empty space-y-3" data-testid="users-empty-state">
              <span aria-hidden="true" className="empty-state-icon">
                <UserCheck className="w-6 h-6" />
              </span>
              <p className="text-(--text-secondary) font-medium" data-testid="users-empty-text">
                {!isFixtureMode && hasActiveUserFilters(usersList.query)
                  ? 'Không tìm thấy người dùng phù hợp với bộ lọc hiện tại.'
                  : USERS_EMPTY_STATE_TEXT}
              </p>
              {!isFixtureMode && hasActiveUserFilters(usersList.query) && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  data-testid="users-clear-filters"
                  className="btn-secondary text-xs py-1.5 px-3"
                >
                  Xóa bộ lọc
                </button>
              )}
            </div>
          ) : (
            /* Populated Table State */
            <div className="modern-card overflow-hidden">
              <div className="overflow-x-auto">
                <table
                  className="modern-table w-full text-left border-collapse text-xs"
                  data-testid="users-table"
                >
                  <thead>
                    <tr className="bg-slate-100/90 border-b border-slate-300 text-slate-700 font-semibold text-xs">
                      {bulkOn && (
                        <th className="py-3 px-3.5 w-10 text-center">
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            aria-label="Chọn tất cả người dùng"
                            data-testid="bulk-select-all"
                            checked={allBulkSelected}
                            disabled={bulk.frozen || !bulkTargets.length}
                            onChange={() =>
                              bulk.toggle(
                                bulkTargets.map((t) => t.id),
                                !allBulkSelected
                              )
                            }
                          />
                        </th>
                      )}
                      {tableColumns.map((column) => (
                        <th
                          key={column}
                          scope="col"
                          className={`py-3 px-3 align-bottom whitespace-normal! ${
                            column === 'identity'
                              ? 'sticky left-0 z-20 bg-slate-100 border-r border-slate-200'
                              : column === 'role'
                                ? roleColumnClass
                                : ''
                          }`}
                        >
                          <span className="clamp-2" title={USER_TABLE_LABELS[column]}>
                            {USER_TABLE_LABELS[column]}
                          </span>
                        </th>
                      ))}
                      <th className="py-3 px-3 text-left whitespace-nowrap sticky right-0 z-20 bg-slate-100 border-l border-slate-200">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {users.map((u: any) => {
                      const userStores: string[] = u.store_scopes || u.assigned_stores || [];
                      const userWarehouses: string[] = u.warehouse_scopes || [];
                      const userCarriers: string[] = u.carrier_account_scopes || [];
                      const isAllStores = userStores.includes('*');
                      const isAllWarehouses = userWarehouses.includes('*');
                      const isAllCarriers = userCarriers.includes('*');

                      const activeOwnersCount = users.filter(
                        (x) => x.role === 'OWNER' && x.status?.toUpperCase() === 'ACTIVE'
                      ).length;
                      const canKnowSoleOwner =
                        isFixtureMode ||
                        (!hasActiveUserFilters(usersList.query) &&
                          serverTotal !== null &&
                          serverTotal <= users.length);
                      const isCurrentActor = Boolean(user?.id && u.id === user.id);
                      const isSoleActiveOwner =
                        canKnowSoleOwner &&
                        u.role === 'OWNER' &&
                        u.status?.toUpperCase() === 'ACTIVE' &&
                        activeOwnersCount <= 1;

                      const normalizedStatus = (u.status || 'ACTIVE').toUpperCase();
                      const roleLabel = userRoleLabel(String(u.role), u.custom_role?.name);

                      const cells = {
                        identity: (
                          <td
                            key="identity"
                            className="py-3 px-3 sticky left-0 z-10 bg-white group-hover:bg-orange-50 border-r border-slate-200"
                          >
                            <div className="flex w-32 items-center gap-2.5 md:w-auto md:min-w-40 md:max-w-56">
                              <div className="hidden w-8 h-8 rounded-full bg-orange-50 border border-orange-200 text-orange-700 items-center justify-center font-bold text-xs shrink-0 md:flex">
                                {u.full_name ? u.full_name.charAt(0).toUpperCase() : '?'}
                              </div>
                              {/* Two lines at most (DESIGN.md): name and role, then the contact,
                                  each truncated with the full text in a tooltip. */}
                              <div className="min-w-0">
                                <span
                                  className="block truncate text-xs"
                                  title={
                                    showRoleWithIdentity
                                      ? `${u.full_name} · ${roleLabel}`
                                      : u.full_name
                                  }
                                >
                                  <strong className="text-slate-900 font-semibold">
                                    {u.full_name}
                                  </strong>
                                  {showRoleWithIdentity && (
                                    <span className="2xl:hidden">
                                      <span aria-hidden="true" className="text-slate-500">
                                        {' · '}
                                      </span>
                                      <span className="font-medium text-slate-700">
                                        {roleLabel}
                                      </span>
                                    </span>
                                  )}
                                </span>
                                <span
                                  className="block truncate font-mono text-xs text-slate-500"
                                  title={u.email || u.phone || undefined}
                                >
                                  {u.email || u.phone || 'Chưa cập nhật'}
                                </span>
                              </div>
                            </div>
                          </td>
                        ),
                        role: (
                          <td
                            key="role"
                            className={`py-3 px-3 whitespace-nowrap ${roleColumnClass}`}
                          >
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full border text-xs font-semibold whitespace-nowrap ${
                                String(u.role) === 'OWNER'
                                  ? 'bg-purple-50 text-purple-700 border-purple-200'
                                  : String(u.role) === 'ACCOUNTANT'
                                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                                    : String(u.role) === 'OPS_CSKH'
                                      ? 'bg-amber-50 text-amber-700 border-amber-200'
                                      : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {roleLabel}
                            </span>
                          </td>
                        ),
                        store_scopes: (
                          <td key="store_scopes" className="py-3 px-3">
                            <div className="flex min-w-28 max-w-48 flex-wrap gap-1">
                              {isAllStores ? (
                                <span className="px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 font-semibold text-xs inline-flex items-center gap-1">
                                  <Building2 className="w-3 h-3" />
                                  <span>Toàn Hệ Thống (*)</span>
                                </span>
                              ) : !userStores.length ? (
                                <span className="text-xs text-slate-500 italic whitespace-nowrap">
                                  không gán phạm vi
                                </span>
                              ) : (
                                userStores.map((s) => (
                                  <span
                                    key={s}
                                    className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 font-medium text-xs inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <Store className="w-3 h-3 text-slate-400" />
                                    <span>{s}</span>
                                  </span>
                                ))
                              )}
                            </div>
                          </td>
                        ),
                        warehouse_scopes: (
                          <td key="warehouse_scopes" className="py-3 px-3">
                            <div className="flex min-w-28 max-w-48 flex-wrap gap-1">
                              {isAllWarehouses ? (
                                <span className="px-2 py-0.5 rounded-md bg-purple-50 border border-purple-200 text-purple-700 font-semibold text-xs inline-flex items-center gap-1">
                                  <Warehouse className="w-3 h-3" />
                                  <span>Tất Cả Kho (*)</span>
                                </span>
                              ) : !userWarehouses.length ? (
                                <span className="text-xs text-slate-500 italic whitespace-nowrap">
                                  không gán phạm vi
                                </span>
                              ) : (
                                userWarehouses.map((w) => (
                                  <span
                                    key={w}
                                    className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 font-medium text-xs inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <Warehouse className="w-3 h-3 text-slate-400" />
                                    <span>{w}</span>
                                  </span>
                                ))
                              )}
                            </div>
                          </td>
                        ),
                        carrier_account_scopes: (
                          <td key="carrier_account_scopes" className="py-3 px-3">
                            <div className="flex min-w-28 max-w-48 flex-wrap gap-1">
                              {isAllCarriers ? (
                                <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold text-xs inline-flex items-center gap-1">
                                  <span>Tất Cả TK Vận Chuyển (*)</span>
                                </span>
                              ) : !userCarriers.length ? (
                                <span className="text-xs text-slate-500 italic whitespace-nowrap">
                                  không gán phạm vi
                                </span>
                              ) : (
                                userCarriers.map((c) => (
                                  <span
                                    key={c}
                                    className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 font-medium text-xs inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <span>{c}</span>
                                  </span>
                                ))
                              )}
                            </div>
                          </td>
                        ),
                        last_active_at: (
                          <td
                            key="last_active_at"
                            className="py-3 px-3 font-mono text-xs text-slate-600"
                          >
                            {u.last_active_at ? (
                              <span className="block min-w-20">
                                {new Date(u.last_active_at).toLocaleString('vi-VN')}
                              </span>
                            ) : (
                              <span className="font-sans text-slate-500 italic whitespace-nowrap">
                                Chưa hoạt động
                              </span>
                            )}
                          </td>
                        ),
                        status: (
                          <td key="status" className="py-3 px-3 whitespace-nowrap">
                            <StatusBadge
                              tone={userStatusTone(normalizedStatus)}
                              status={normalizedStatus}
                              label={USER_STATUS_LABEL[normalizedStatus] ?? normalizedStatus}
                              className="rounded-full"
                              testId={`status-badge-${u.id}`}
                            />
                          </td>
                        ),
                        full_name: (
                          <td key="full_name" className="py-3.5 px-4 font-semibold">
                            {u.full_name || 'Chưa cập nhật'}
                          </td>
                        ),
                        email: (
                          <td key="email" className="py-3.5 px-4 font-mono">
                            {u.email || 'Chưa cập nhật'}
                          </td>
                        ),
                        created_at: (
                          <td key="created_at" className="py-3.5 px-4 tabular-nums">
                            {u.created_at
                              ? USER_COLUMN_DATE.format(new Date(u.created_at))
                              : 'Chưa cập nhật'}
                          </td>
                        ),
                      };

                      return (
                        <tr
                          key={u.id}
                          className="group hover:bg-orange-50/60 transition"
                          data-testid={`user-row-${u.id}`}
                        >
                          {bulkOn && (
                            <td className="py-3.5 px-4">
                              {isUuid(u.id) && (
                                <input
                                  type="checkbox"
                                  className="h-4 w-4"
                                  aria-label={`Chọn ${u.full_name || u.email || u.id}`}
                                  data-testid={`bulk-select-${u.id}`}
                                  checked={bulk.selected.includes(u.id)}
                                  disabled={bulk.frozen}
                                  onChange={(e) => bulk.toggle([u.id], e.target.checked)}
                                />
                              )}
                            </td>
                          )}
                          {tableColumns.map((column) => cells[column])}

                          <td className="py-2.5 px-3 text-left whitespace-nowrap sticky right-0 z-10 bg-white group-hover:bg-orange-50 border-l border-slate-200">
                            <div className="grid w-32 grid-cols-4 items-center gap-0.5 [&>button]:max-w-full md:inline-flex md:w-auto md:gap-1">
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(u)}
                                className="col-span-full inline-flex min-h-8 items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700 md:min-h-0 md:justify-start"
                                aria-label={`Phân quyền cho ${u.full_name || u.email || u.id}`}
                                title="Chỉnh sửa thông tin & phân quyền"
                                data-testid={`edit-btn-${u.id}`}
                              >
                                <Sliders className="w-3.5 h-3.5 shrink-0" />
                                <span className="md:sr-only">Phân quyền</span>
                              </button>

                              <button
                                type="button"
                                data-testid={`edit-scopes-btn-${u.id}`}
                                onClick={() => handleOpenEdit(u)}
                                aria-label={`Gán phạm vi cho ${u.full_name || u.email || u.id}`}
                                title="Gán phạm vi chi nhánh, kho & hãng vận chuyển"
                                className="w-8 h-8 rounded-lg inline-flex items-center justify-center border border-transparent text-indigo-600 hover:bg-indigo-50 hover:border-indigo-200 transition-colors cursor-pointer"
                              >
                                <Building2 className="w-4 h-4 shrink-0" />
                              </button>

                              {normalizedStatus === 'ACTIVE' && (
                                <button
                                  type="button"
                                  disabled={isCurrentActor || isSoleActiveOwner}
                                  aria-label={`Tạm dừng ${u.full_name || u.email || u.id}`}
                                  title={
                                    isCurrentActor
                                      ? 'Bạn không thể tự tạm dừng tài khoản của chính mình'
                                      : isSoleActiveOwner
                                        ? 'Không thể tạm dừng chủ sở hữu duy nhất còn hoạt động của cửa hàng'
                                        : 'Tạm dừng tài khoản người dùng'
                                  }
                                  onClick={() => handleOpenSuspend(u)}
                                  className={`w-8 h-8 rounded-lg inline-flex items-center justify-center border border-transparent text-amber-600 hover:bg-amber-50 hover:border-amber-200 transition-colors ${
                                    isCurrentActor || isSoleActiveOwner
                                      ? 'opacity-35 cursor-not-allowed hover:bg-transparent hover:border-transparent'
                                      : 'cursor-pointer'
                                  }`}
                                  data-testid={`suspend-btn-${u.id}`}
                                >
                                  <ShieldAlert className="w-4 h-4 shrink-0" />
                                </button>
                              )}

                              {normalizedStatus === 'SUSPENDED' && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenActivate(u)}
                                  aria-label={`Kích hoạt ${u.full_name || u.email || u.id}`}
                                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center border border-transparent text-emerald-600 hover:bg-emerald-50 hover:border-emerald-200 transition-colors cursor-pointer"
                                  title="Kích hoạt lại tài khoản người dùng"
                                  data-testid={`activate-btn-${u.id}`}
                                >
                                  <RotateCcw className="w-4 h-4 shrink-0" />
                                </button>
                              )}

                              {normalizedStatus !== 'DISABLED' && (
                                <button
                                  type="button"
                                  disabled={isCurrentActor || isSoleActiveOwner}
                                  aria-label={`Vô hiệu hóa ${u.full_name || u.email || u.id}`}
                                  title={
                                    isCurrentActor
                                      ? 'Bạn không thể tự vô hiệu hóa tài khoản của chính mình'
                                      : isSoleActiveOwner
                                        ? 'Không thể vô hiệu hóa chủ sở hữu duy nhất còn hoạt động của cửa hàng'
                                        : 'Vô hiệu hóa vĩnh viễn tài khoản người dùng'
                                  }
                                  onClick={() => handleOpenDeactivate(u)}
                                  className={`w-8 h-8 rounded-lg inline-flex items-center justify-center border border-transparent text-rose-600 hover:bg-rose-50 hover:border-rose-200 transition-colors ${
                                    isCurrentActor || isSoleActiveOwner
                                      ? 'opacity-35 cursor-not-allowed hover:bg-transparent hover:border-transparent'
                                      : 'cursor-pointer'
                                  }`}
                                  data-testid={`deactivate-btn-${u.id}`}
                                >
                                  <Trash2 className="w-4 h-4 shrink-0" />
                                </button>
                              )}

                              {!isCurrentActor && isUuid(u.id) && (
                                <button
                                  type="button"
                                  disabled={!!mfaReset.locked}
                                  aria-label={`Đặt lại MFA cho ${u.full_name || u.email || u.id}`}
                                  title={
                                    mfaReset.locked
                                      ? 'Đặt lại MFA đã bị khóa trong phiên này'
                                      : 'Đặt lại xác thực hai yếu tố (MFA)'
                                  }
                                  onClick={() =>
                                    mfaReset.open({
                                      id: u.id,
                                      name: String(u.full_name || u.email || u.id),
                                    })
                                  }
                                  className={`w-8 h-8 rounded-lg inline-flex items-center justify-center border border-transparent text-slate-600 hover:bg-slate-100 hover:border-slate-200 transition-colors ${
                                    mfaReset.locked
                                      ? 'opacity-35 cursor-not-allowed'
                                      : 'cursor-pointer'
                                  }`}
                                  data-testid={`mfa-reset-btn-${u.id}`}
                                >
                                  <Key className="w-4 h-4 shrink-0" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {!isFixtureMode && !isUsersForbidden && !serverUsersError && (
            <UserListPager
              query={usersList.query}
              total={serverTotal}
              busy={usersLoading}
              onChange={usersList.setQuery}
            />
          )}
        </div>
      )}

      {/* SUBTAB: INVITATIONS (FEAT-USR-01) */}
      {activeSubTab === 'invitations' && (
        <div
          className="space-y-4"
          role="tabpanel"
          id="users-panel-invitations"
          aria-labelledby="users-tab-invitations"
        >
          {isForbidden ? (
            <div className="p-8 text-center bg-amber-50/60 border border-amber-200 rounded-2xl space-y-2 animate-in fade-in">
              <ShieldAlert className="w-10 h-10 text-amber-600 mx-auto" />
              <h4 className="font-bold text-sm text-slate-800">{INVITATIONS_FORBIDDEN_TEXT}</h4>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Tài khoản của bạn ({user?.role || 'Người dùng'}) không có quyền Quản lý người dùng
                và vai trò (Manage users/roles). Vui lòng liên hệ Chủ cửa hàng (OWNER) để được cấp
                quyền.
              </p>
            </div>
          ) : (
            <>
              {/* Error banner with retry */}
              {invitationsError && (
                <div className="p-3.5 bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{invitationsError}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void fetchInvitations()}
                      className="px-2.5 py-1 bg-red-100 hover:bg-red-200 text-red-800 rounded font-semibold transition"
                    >
                      {INVITATIONS_RETRY_LABEL}
                    </button>
                    <button
                      type="button"
                      onClick={() => setInvitationsError(null)}
                      className="text-red-500 hover:text-red-700 font-bold ml-1"
                    >
                      <X className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {/* Filter and stats bar */}
              <div className="modern-card p-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-slate-50/60">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-700">Lọc theo trạng thái:</span>
                  <div className="flex flex-wrap gap-1">
                    {[
                      { key: 'ALL', label: 'Tất cả' },
                      { key: 'PENDING', label: 'Đang chờ' },
                      { key: 'EXPIRED', label: 'Hết hạn' },
                      { key: 'ACCEPTED', label: 'Đã chấp nhận' },
                      { key: 'CANCELLED', label: 'Đã hủy' },
                    ].map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => setInvitationsStatusFilter(f.key)}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition ${
                          invitationsStatusFilter === f.key
                            ? 'bg-blue-600 text-white shadow-sm'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void fetchInvitations()}
                    disabled={invitationsLoading}
                    aria-label="Làm mới danh sách lời mời"
                    className="p-1.5 border border-slate-200 bg-white hover:bg-slate-50 rounded-lg text-slate-600 text-xs transition"
                    title="Làm mới danh sách"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${invitationsLoading ? 'animate-spin' : ''}`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsInviteOpen(true)}
                    disabled={!!limitMsg}
                    className="btn-primary text-xs"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>+ Gửi Lời Mời Mới</span>
                  </button>
                </div>
              </div>

              {/* Table / List: dismissible retry alert only on error with zero rows; keep last successful rows on refresh failure */}
              {!(invitationsError && invitations.length === 0) && (
                <div className="modern-card overflow-hidden">
                  {invitationsLoading ? (
                    <div className="p-6 space-y-3 animate-pulse">
                      <div className="h-4 bg-slate-200 rounded w-1/4" />
                      <div className="h-10 bg-slate-100 rounded" />
                      <div className="h-10 bg-slate-100 rounded" />
                      <div className="h-10 bg-slate-100 rounded" />
                    </div>
                  ) : invitations.length === 0 ? (
                    <div className="text-center py-12 px-4">
                      <Mail className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                      <h4 className="font-bold text-sm text-slate-700">
                        {INVITATIONS_EMPTY_STATE_TEXT}
                      </h4>
                      <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                        Hiện không có lời mời nào trong mục này. Bạn có thể nhấn &quot;Gửi Lời Mời
                        Mới&quot; để mời thêm nhân sự vào cửa hàng.
                      </p>
                      <button
                        type="button"
                        onClick={() => setIsInviteOpen(true)}
                        disabled={!!limitMsg}
                        className="btn-primary text-xs mt-4 inline-flex items-center gap-1.5"
                      >
                        <UserPlus className="w-3.5 h-3.5" /> Gửi Lời Mời Mới
                      </button>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                            <th className="py-3 px-4">Người Nhận</th>
                            <th className="py-3 px-4">Vai Trò Chỉ Định</th>
                            <th className="py-3 px-4">Phạm Vi Chi Nhánh / Kho</th>
                            <th className="py-3 px-4">Trạng Thái</th>
                            <th className="py-3 px-4">Thời Gian Hết Hạn</th>
                            <th className="py-3 px-4 text-right">Thao Tác</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {invitations.map((inv) => {
                            const isExpired = inv.status === 'EXPIRED';
                            const isPending = inv.status === 'PENDING';
                            const isAccepted = inv.status === 'ACCEPTED';
                            const isCancelled = inv.status === 'CANCELLED';
                            const isLoadingAction = actionLoadingId === inv.id;

                            return (
                              <tr key={inv.id} className="hover:bg-slate-50/80 transition">
                                <td className="py-3 px-4">
                                  <div className="font-bold text-slate-900 flex items-center gap-1.5">
                                    {inv.email ? (
                                      <>
                                        <Mail className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                        <span>{inv.email}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Phone className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                        <span>{inv.phone}</span>
                                      </>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-slate-600 mt-0.5">
                                    Tạo ngày: {new Date(inv.created_at).toLocaleDateString('vi-VN')}
                                  </div>
                                </td>

                                <td className="py-3 px-4">
                                  <span className="inline-block px-2 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-700">
                                    {inv.role === 'OWNER' && 'Chủ Cửa Hàng'}
                                    {inv.role === 'OPS_CSKH' && 'CSKH / Vận Hành'}
                                    {inv.role === 'WAREHOUSE' && 'Thủ Kho'}
                                    {inv.role === 'ACCOUNTANT' && 'Kế Toán'}
                                  </span>
                                </td>

                                <td className="py-3 px-4">
                                  <div className="space-y-1">
                                    <div className="flex flex-wrap gap-1">
                                      {inv.store_scopes?.length > 0 ? (
                                        inv.store_scopes.map((sc: string) => (
                                          <span
                                            key={sc}
                                            className="text-[10px] bg-blue-50 text-blue-700 px-1.5 py-0.2 rounded font-medium"
                                          >
                                            {sc}
                                          </span>
                                        ))
                                      ) : (
                                        <span className="text-[10px] text-slate-600">
                                          không gán phạm vi
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex flex-wrap gap-1">
                                      {inv.warehouse_scopes?.length > 0 &&
                                        inv.warehouse_scopes.map((wh: string) => (
                                          <span
                                            key={wh}
                                            className="text-[10px] bg-indigo-50 text-indigo-700 px-1.5 py-0.2 rounded font-medium"
                                          >
                                            {wh}
                                          </span>
                                        ))}
                                    </div>
                                  </div>
                                </td>

                                <td className="py-3 px-4">
                                  {isPending && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                      <Clock className="w-3 h-3" /> Đang chờ xử lý
                                    </span>
                                  )}
                                  {isAccepted && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      <Check className="w-3 h-3" /> Đã chấp nhận
                                    </span>
                                  )}
                                  {isExpired && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-50 text-red-700 border border-red-200">
                                      <AlertCircle className="w-3 h-3" /> Đã hết hạn
                                    </span>
                                  )}
                                  {isCancelled && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                                      Đã hủy
                                    </span>
                                  )}
                                </td>

                                <td className="py-3 px-4 text-slate-600">
                                  <div>{new Date(inv.expires_at).toLocaleDateString('vi-VN')}</div>
                                  <div className="text-[10px] text-slate-600">
                                    {new Date(inv.expires_at).toLocaleTimeString('vi-VN')}
                                  </div>
                                </td>

                                <td className="py-3 px-4 text-right">
                                  <div className="flex items-center justify-end gap-1.5">
                                    {/* Recovery: Resend button for unconsumed PENDING and EXPIRED (Finding 5) */}
                                    {isInvitationResendable(inv.status, inv.consumed_at) && (
                                      <button
                                        type="button"
                                        onClick={() => void handleResendInvite(inv.id)}
                                        disabled={isLoadingAction}
                                        className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded font-semibold text-xs flex items-center gap-1 transition"
                                      >
                                        {isLoadingAction ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <RefreshCw className="w-3 h-3" />
                                        )}
                                        <span>Gửi lại</span>
                                      </button>
                                    )}

                                    {/* Cancel button for PENDING */}
                                    {isPending && (
                                      <button
                                        type="button"
                                        onClick={() => setCancelInviteId(inv.id)}
                                        disabled={isLoadingAction}
                                        className="px-2.5 py-1 bg-slate-100 hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-slate-600 border border-slate-200 rounded font-semibold text-xs flex items-center gap-1 transition"
                                      >
                                        {isLoadingAction ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <span>Hủy lời mời</span>
                                        )}
                                      </button>
                                    )}

                                    {isAccepted && (
                                      <span className="text-[11px] text-slate-400 italic">
                                        Đã kích hoạt
                                      </span>
                                    )}
                                    {isCancelled && (
                                      <span className="text-[11px] text-slate-400 italic">
                                        Đã hủy bỏ
                                      </span>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* MODAL: EDIT USER PERMISSIONS & SCOPES */}
      {editingUser && !isUsersForbidden && (
        <div
          className="fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4 animate-in fade-in"
          data-testid="scope-edit-modal"
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg max-h-full overflow-y-auto w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95">
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                  <Sliders className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
                    Phân Quyền & Gán Phạm Vi Cho Nhân Viên
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {editingUser.full_name} ({editingUser.email || editingUser.phone})
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp thoại phân quyền"
                onClick={() => setEditingUser(null)}
                className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center font-bold text-xs"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            {(scopeSaveError || editError) && (
              <div
                role="alert"
                className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center gap-2"
                data-testid="scope-save-error"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{scopeSaveError || editError}</span>
              </div>
            )}

            <form onSubmit={handleSaveUserPermissions} className="space-y-4">
              <div>
                <label htmlFor="staff-edit-name" className="font-bold text-slate-700 block mb-1">
                  Họ và Tên Nhân Viên <span className="text-rose-500">*</span>:
                </label>
                <input
                  type="text"
                  value={editFullName}
                  onChange={(e) => setEditFullName(e.target.value)}
                  placeholder="Nhập họ và tên..."
                  className="modern-input w-full text-xs font-semibold"
                  id="staff-edit-name"
                  data-testid="edit-fullname-input"
                />
                {fieldErrors.full_name && (
                  <p className="text-xs text-rose-600 mt-1" data-testid="field-error-full-name">
                    {fieldErrors.full_name}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="staff-edit-role" className="mb-1 block font-bold text-slate-700">
                  Vai trò
                </label>
                {initialEditRole(editingUser.role).readOnly ? (
                  <>
                    <input
                      id="staff-edit-role"
                      type="text"
                      readOnly
                      value={userRoleLabel(String(editingUser.role ?? ''))}
                      className="modern-input w-full text-xs font-semibold bg-slate-50 text-slate-600"
                      data-testid="edit-role-readonly"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Vai trò này không đổi được tại đây. Lưu hộp thoại chỉ cập nhật họ tên và phạm
                      vi; vai trò được giữ nguyên.
                    </p>
                  </>
                ) : (
                  <select
                    id="staff-edit-role"
                    value={editRole}
                    onChange={(event) => {
                      setEditRole(event.target.value);
                      setConfirmOwnerRemoval(false);
                    }}
                    className="modern-input w-full text-xs font-semibold"
                    data-testid="edit-role-select"
                  >
                    {EDIT_ROLE_OPTIONS.filter(
                      (option) =>
                        option.value !== 'OWNER' ||
                        user?.role === 'OWNER' ||
                        editingUser.role === 'OWNER'
                    ).map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {!initialEditRole(editingUser.role).readOnly && token ? (
                <CustomRolePicker
                  key={token}
                  token={token}
                  currentId={currentCustomId}
                  currentName={editingUser.custom_role?.name}
                  value={selectedCustomId}
                  onChange={(id) => setCustomRoleDraft({ token, id })}
                  disabled={mutationLoading}
                />
              ) : (
                currentCustomId && (
                  <p>
                    Vai trò tùy chỉnh hiện tại: {editingUser.custom_role?.name || currentCustomId}
                  </p>
                )
              )}

              <div>
                <StaffScopePicker
                  key={token}
                  kind="branch"
                  token={token}
                  selected={editStoreScopes}
                  actorScopes={bulk.scopeGrants.store_scopes}
                  onChange={setEditStoreScopes}
                />
                {fieldErrors.store_scopes && (
                  <p className="text-xs text-rose-600 mt-1" data-testid="field-error-store-scopes">
                    {fieldErrors.store_scopes}
                  </p>
                )}
              </div>

              <div>
                <StaffScopePicker
                  key={token}
                  kind="warehouse"
                  token={token}
                  selected={editWarehouseScopes}
                  actorScopes={bulk.scopeGrants.warehouse_scopes}
                  onChange={setEditWarehouseScopes}
                />
                {fieldErrors.warehouse_scopes && (
                  <p
                    className="text-xs text-rose-600 mt-1"
                    data-testid="field-error-warehouse-scopes"
                  >
                    {fieldErrors.warehouse_scopes}
                  </p>
                )}
              </div>

              {/* 3. Carrier Account Scopes */}
              <div>
                <label className="font-bold text-slate-700 block mb-1.5">
                  Phạm Vi Tài Khoản Vận Chuyển (Carrier Accounts):
                </label>
                <div className="space-y-2 p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-900 pb-1.5 border-b border-slate-200">
                    <input
                      type="checkbox"
                      data-testid="carrier-scope-wildcard"
                      checked={editCarrierScopes.includes('*')}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setEditCarrierScopes(['*']);
                        } else {
                          setEditCarrierScopes([]);
                        }
                      }}
                      className="rounded text-blue-600"
                    />
                    <span>Tất Cả Tài Khoản Vận Chuyển (*)</span>
                  </label>

                  {!editCarrierScopes.includes('*') && (
                    <div className="space-y-1.5 pt-1">
                      <input
                        type="text"
                        data-testid="carrier-scopes-input"
                        placeholder="Mã tài khoản vận chuyển, phân cách bằng dấu phẩy"
                        value={editCarrierScopes.join(', ')}
                        onChange={(e) => {
                          const val = e.target.value;
                          const items = val
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean);
                          setEditCarrierScopes(items);
                        }}
                        className="modern-input w-full text-xs font-mono"
                      />
                      <span className="text-[10px] text-slate-400 block">
                        Nhập mã tài khoản vận chuyển (ví dụ: c0000000-0000-0000-0000-000000000001)
                      </span>
                    </div>
                  )}
                </div>
                {fieldErrors.carrier_account_scopes && (
                  <p
                    className="text-xs text-rose-600 mt-1"
                    data-testid="field-error-carrier-scopes"
                  >
                    {fieldErrors.carrier_account_scopes}
                  </p>
                )}
              </div>

              {(() => {
                const notice = confirmOwnerRemoval
                  ? ownerRemovalNotice({
                      currentRole: String(editingUser.role),
                      nextRole: editRole,
                      isSelf: editingUser.id === user?.id,
                      targetName: editingUser.full_name || editingUser.email || editingUser.phone,
                    })
                  : null;
                if (!notice) return null;
                return (
                  <div
                    role="alertdialog"
                    aria-labelledby="owner-removal-title"
                    aria-describedby="owner-removal-body"
                    className="p-3 bg-rose-50 border border-rose-200 text-rose-900 rounded-xl space-y-2"
                    data-testid="owner-removal-confirm"
                  >
                    <strong id="owner-removal-title" className="block text-xs font-bold">
                      {notice.title}
                    </strong>
                    <p id="owner-removal-body" className="text-[11px] leading-relaxed">
                      {notice.body}
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        onClick={() => {
                          setConfirmOwnerRemoval(false);
                          setEditRole('OWNER');
                        }}
                        data-testid="owner-removal-cancel"
                      >
                        {notice.cancelLabel}
                      </button>
                      <button
                        type="button"
                        className="btn-danger text-xs"
                        disabled={mutationLoading || scopeSaveLoading}
                        onClick={(event) => void handleSaveUserPermissions(event, true)}
                        data-testid="owner-removal-confirm-btn"
                      >
                        {notice.confirmLabel}
                      </button>
                    </div>
                  </div>
                );
              })()}

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  disabled={mutationLoading}
                  className="btn-secondary text-xs"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={mutationLoading || scopeSaveLoading || confirmOwnerRemoval}
                  className="btn-primary text-xs flex items-center gap-1.5"
                  data-testid="save-scopes-submit-btn"
                >
                  {(mutationLoading || scopeSaveLoading) && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>Lưu Phân Quyền &amp; Phạm Vi</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: SUSPEND USER */}
      {suspendingUser && (
        <div
          className="fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4 animate-in fade-in"
          data-testid="suspend-user-modal"
        >
          <div
            ref={suspendDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="suspend-user-title"
            tabIndex={-1}
            className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95"
          >
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="suspend-user-title" className="font-bold text-sm text-slate-900">
                    Tạm Dừng Người Dùng
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {suspendingUser.full_name} ({suspendingUser.email || suspendingUser.phone})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSuspendingUser(null)}
                className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center font-bold text-xs"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Tài khoản sẽ bị tạm ngưng truy cập vào hệ thống ngay lập tức và toàn bộ các phiên làm
              việc đang hoạt động sẽ bị thu hồi.
            </p>

            {suspensionError && (
              <div
                role="alert"
                className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center gap-2"
                data-testid="suspend-reason-error"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{suspensionError}</span>
              </div>
            )}

            <div>
              <label className="font-bold text-slate-700 block mb-1">
                Lý Do Tạm Dừng <span className="text-rose-500">*</span>:
              </label>
              <textarea
                value={suspensionReason}
                onChange={(e) => setSuspensionReason(e.target.value)}
                placeholder="Nhập lý do tạm dừng tài khoản (bắt buộc)..."
                rows={3}
                className="modern-input w-full text-xs"
                data-testid="suspend-reason-input"
              />
            </div>

            <div className="pt-3 border-t border-slate-100 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setSuspendingUser(null)}
                disabled={mutationLoading}
                className="btn-secondary text-xs"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmSuspend()}
                disabled={mutationLoading}
                className="btn-primary text-xs bg-amber-600 hover:bg-amber-700 text-white flex items-center gap-1.5"
                data-testid="confirm-suspend-btn"
              >
                {mutationLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Xác Nhận Tạm Dừng</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ACTIVATE USER */}
      {activatingUser && (
        <div
          className="fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4 animate-in fade-in"
          data-testid="activate-user-modal"
        >
          <div
            ref={activateDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="activate-user-title"
            tabIndex={-1}
            className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95"
          >
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="activate-user-title" className="font-bold text-sm text-slate-900">
                    Kích Hoạt Lại Người Dùng
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {activatingUser.full_name} ({activatingUser.email || activatingUser.phone})
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp thoại kích hoạt"
                onClick={() => setActivatingUser(null)}
                className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center font-bold text-xs"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Bạn có chắc chắn muốn kích hoạt lại tài khoản này? Người dùng sẽ có thể đăng nhập và
              tiếp tục làm việc bình thường.
            </p>

            <div className="pt-3 border-t border-slate-100 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setActivatingUser(null)}
                disabled={mutationLoading}
                className="btn-secondary text-xs"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmActivate()}
                disabled={mutationLoading}
                className="btn-primary text-xs bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5"
                data-testid="confirm-activate-btn"
              >
                {mutationLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Xác Nhận Kích Hoạt</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: DEACTIVATE USER */}
      {mfaReset.target && <AdminMfaResetDialog key={mfaReset.target.id} reset={mfaReset} />}
      {bulk.draft && !isUsersForbidden && <UserBulkStatusDialog bulk={bulk} />}
      {activeSubTab === 'invitations' && cancelInviteId && (
        <Sheet
          open
          onOpenChange={(open) => !open && setCancelInviteId(null)}
          title="Hủy lời mời"
          variant="command"
        >
          <div className="space-y-4 p-4 text-sm">
            <p>Người nhận sẽ không thể tham gia cửa hàng bằng lời mời này.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setCancelInviteId(null)}
              >
                Giữ lời mời
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={() => {
                  setCancelInviteId(null);
                  void handleCancelInvite(cancelInviteId);
                }}
              >
                Xác nhận hủy lời mời
              </button>
            </div>
          </div>
        </Sheet>
      )}

      {deactivatingUser && (
        <div
          className="fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4 animate-in fade-in"
          data-testid="deactivate-user-modal"
        >
          <div
            ref={deactivateDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="deactivate-user-title"
            tabIndex={-1}
            className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95"
          >
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="deactivate-user-title" className="font-bold text-sm text-slate-900">
                    Vô Hiệu Hóa Vĩnh Viễn Tài Khoản
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {deactivatingUser.full_name} ({deactivatingUser.email || deactivatingUser.phone}
                    )
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeactivatingUser(null)}
                className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center font-bold text-xs"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl space-y-1">
              <strong className="block text-[11px] font-bold">Lưu ý quan trọng:</strong>
              <p className="text-[11px] leading-relaxed">
                Tài khoản sẽ được chuyển sang trạng thái <strong>Vô hiệu hóa (DISABLED)</strong>.
                Toàn bộ các phiên làm việc sẽ bị thu hồi và tài khoản sẽ không thể đăng nhập lại.
              </p>
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">
                Lý Do Vô Hiệu Hóa (tùy chọn):
              </label>
              <textarea
                value={deactivationReason}
                onChange={(e) => setDeactivationReason(e.target.value)}
                placeholder="Nhập lý do vô hiệu hóa..."
                rows={2}
                className="modern-input w-full text-xs"
                data-testid="deactivate-reason-input"
              />
            </div>

            <div className="pt-3 border-t border-slate-100 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeactivatingUser(null)}
                disabled={mutationLoading}
                className="btn-secondary text-xs"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeactivate()}
                disabled={mutationLoading}
                className="btn-primary text-xs bg-rose-600 hover:bg-rose-700 text-white flex items-center gap-1.5"
                data-testid="confirm-deactivate-btn"
              >
                {mutationLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Xác Nhận Vô Hiệu Hóa</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: INVITE USER */}
      <InviteUserModal
        isOpen={isInviteOpen}
        onClose={() => setIsInviteOpen(false)}
        scopeGrants={bulk.scopeGrants}
        onUserInvited={(_invited: any) => {
          setIsInviteOpen(false);
          setToastMessage(INVITE_SUCCESS_TOAST);
          setActiveSubTab('invitations');
          void fetchInvitations();
          setTimeout(() => setToastMessage(null), 5000);
        }}
      />
    </div>
  );
};

export function resolveMatrixForLiveRoles(
  liveRoles: RoleItem[],
  matrixRows: Array<{ id: string; code: string; feature: string; name?: string }>
) {
  return matrixRows.map((row) => {
    const rolePermissions: Record<string, boolean> = {};
    for (const role of liveRoles) {
      rolePermissions[role.id] = (role.permissions || []).some(
        (p) => p.code === row.code || p.id === row.id
      );
    }
    return {
      id: row.id,
      code: row.code,
      name: row.name || row.feature,
      feature: row.feature,
      roles: rolePermissions,
    };
  });
}
