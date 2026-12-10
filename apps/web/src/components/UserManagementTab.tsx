'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import Link from 'next/link';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  UserCheck,
  UserPlus,
  Trash2,
  Key,
  CheckCircle2,
  ShieldAlert,
  Sliders,
  RotateCcw,
  Building2,
  Filter,
  Mail,
  AlertCircle,
  RefreshCw,
  Loader2,
  UsersRound,
  Ellipsis,
  X,
} from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { FilterBar } from '@/components/ui/FilterBar';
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
  USER_ROLE_LABELS,
  hasActiveUserFilters,
  isSearchTooLong,
  type UserRoleFilter,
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

function scopeSummary(scopes: readonly string[] | undefined, unit: string) {
  if (scopes?.includes('*')) return 'Tất cả ' + unit;
  return scopes?.length ? scopes.length + ' ' + unit : 'Chưa gán';
}

const INVITATION_STATUSES = [
  { value: 'PENDING', label: 'Đang chờ xử lý', tone: 'warn' },
  { value: 'ACCEPTED', label: 'Đã chấp nhận', tone: 'ok' },
  { value: 'EXPIRED', label: 'Đã hết hạn', tone: 'risk' },
  { value: 'CANCELLED', label: 'Đã hủy', tone: 'neutral' },
] as const;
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
const USER_TABLE_LABELS = { identity: 'Nhân viên', ...USER_COLUMN_LABELS };
const USER_COLUMN_DATE = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Ho_Chi_Minh',
});

export const USERS_EMPTY_STATE_TEXT = 'Chưa có nhân viên nào trong cửa hàng';
export const USERS_FORBIDDEN_TEXT = 'Không có quyền truy cập';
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

function displayUserRole(role?: string | null, customRoleName?: string | null): string {
  if (customRoleName?.trim()) return customRoleName.trim();
  if (role === 'PLATFORM_ADMIN') return 'Quản trị viên nền tảng';
  if (role === 'OWNER') return 'Chủ cửa hàng';
  return role && Object.hasOwn(USER_ROLE_LABELS, role) ? USER_ROLE_LABELS[role] : 'Người dùng';
}

function scopeCount(scopes: string[], noun: string): string {
  if (scopes.includes('*')) return `Tất cả ${noun}`;
  return scopes.length ? `${new Set(scopes).size} ${noun}` : 'Không gán phạm vi';
}

export function formatStoreScopeLabel(storeScopes?: string[] | null): string {
  return scopeCount(storeScopes ?? [], 'chi nhánh');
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
        throw new Error('Không thể tải danh sách lời mời');
      }
      setInvitations(data.data || []);
      void fetchPendingInviteCount();
    } catch {
      setInvitationsError('Lỗi kết nối khi tải lời mời');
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
      if (!res.ok) {
        throw new Error('Không thể gửi lại lời mời');
      }
      setToastMessage('Đã cấp lại lời mời thành công và gia hạn 7 ngày');
      void fetchInvitations();
    } catch {
      setInvitationsError('Thao tác gửi lại lời mời thất bại. Vui lòng thử lại.');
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
      if (!res.ok) {
        throw new Error('Không thể hủy lời mời');
      }
      setToastMessage('Đã hủy lời mời thành công');
      void fetchInvitations();
    } catch {
      setInvitationsError('Thao tác hủy lời mời thất bại. Vui lòng thử lại.');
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
    .map((u) => ({ id: u.id, name: String(u.full_name || u.email || 'Nhân viên') }));
  // A paginated response only supplies a total for the active query.
  const completeStatusList = usersList.query.status === 'ALL' && serverTotal === users.length;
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
      await res.json();
      if (!res.ok) {
        throw new Error('Không thể tạm dừng người dùng');
      }
      setToastMessage(USER_SUSPEND_SUCCESS_TOAST);
      setSuspendingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch {
      setSuspensionError('Lỗi khi tạm dừng người dùng');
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
      await res.json();
      if (!res.ok) {
        throw new Error('Không thể kích hoạt lại người dùng');
      }
      setToastMessage(USER_ACTIVATE_SUCCESS_TOAST);
      setActivatingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch {
      setToastMessage('Lỗi khi kích hoạt lại người dùng');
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
      await res.json();
      if (!res.ok) {
        throw new Error('Không thể vô hiệu hóa tài khoản');
      }
      setToastMessage(USER_DEACTIVATE_SUCCESS_TOAST);
      setDeactivatingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch {
      setToastMessage('Lỗi khi vô hiệu hóa tài khoản');
      setTimeout(() => setToastMessage(null), 5000);
    } finally {
      setMutationLoading(false);
    }
  };

  return (
    <div className="min-w-0 w-full space-y-4">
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
        description="Quản lý vai trò và phạm vi làm việc của nhân viên theo chi nhánh, kho và tài khoản vận chuyển."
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
              <span>Mời nhân viên</span>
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
              compact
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
            <SectionCard title="Bộ lọc nhân viên" flush>
              <div
                role="group"
                aria-label="Lọc theo trạng thái"
                className="flex gap-1 overflow-x-auto border-b border-(--border-subtle) px-4"
              >
                {STATUS_FILTER_OPTIONS.map(({ value, label }) => {
                  const active = usersList.query.status === value;
                  const count = active
                    ? serverTotal
                    : completeStatusList
                      ? users.filter((u) => u.status?.toUpperCase() === value).length
                      : null;
                  return (
                    <button
                      type="button"
                      key={value}
                      aria-pressed={active}
                      data-testid={`user-status-${value}`}
                      onClick={() => !isFixtureMode && usersList.setQuery({ status: value })}
                      className={`shrink-0 border-b-2 px-2 py-2 text-sm font-medium ${active ? 'border-(--primary) text-(--surface-brand-text)' : 'border-transparent text-(--text-secondary)'}`}
                    >
                      {value === 'ALL' ? 'Tất cả' : label}{' '}
                      {count !== null && (
                        <span className="rounded-full bg-(--bg-subtle) px-1.5 text-xs tabular-nums">
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <FilterBar
                label="Lọc nhân viên"
                idPrefix="staff"
                className="p-4"
                fields={[
                  {
                    id: 'search',
                    label: 'Từ khóa',
                    kind: 'search',
                    value: searchInput,
                    appliedValue: usersList.query.search,
                  },
                  {
                    id: 'role',
                    label: 'Vai trò',
                    kind: 'select',
                    value: usersList.query.role === 'ALL' ? '' : usersList.query.role,
                    options: [...ROLE_FILTER_OPTIONS],
                  },
                  {
                    id: 'status',
                    label: 'Trạng thái',
                    kind: 'select',
                    value: usersList.query.status === 'ALL' ? '' : usersList.query.status,
                    options: [...STATUS_FILTER_OPTIONS],
                  },
                ]}
                onSubmit={handleSearchSubmit}
                onClear={handleResetFilters}
                onChange={(id) => {
                  if (id === 'search') handleClearSearch();
                  else if (!isFixtureMode && (id === 'role' || id === 'status'))
                    usersList.setQuery({ [id]: 'ALL' });
                }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
                  <div className="relative min-w-0 flex-1">
                    <input
                      type="text"
                      aria-label="Tìm kiếm người dùng theo tên, email hoặc số điện thoại"
                      placeholder="Tên, email hoặc số điện thoại"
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
                </div>

                <select
                  aria-label="Lọc theo vai trò"
                  value={usersList.query.role}
                  onChange={(e) => {
                    if (!isFixtureMode) {
                      usersList.setQuery({ role: e.target.value as UserRoleFilter });
                    }
                  }}
                  className="modern-input w-auto text-sm"
                  data-testid="user-role-filter"
                >
                  {ROLE_FILTER_OPTIONS.map((opt) => (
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
              </FilterBar>
              <span className="sr-only">
                Tổng số <strong data-testid="user-count">{serverTotal ?? '—'}</strong> nhân viên
              </span>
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
            </SectionCard>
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
              <div data-testid="users-forbidden-callout">
                <div data-testid="users-forbidden-state">
                  <EmptyState
                    icon={ShieldAlert}
                    title={USERS_FORBIDDEN_TEXT}
                    description="Liên hệ chủ cửa hàng để được cấp quyền quản lý nhân viên."
                    action={
                      <Link href="/" className="btn-secondary">
                        Về tổng quan
                      </Link>
                    }
                  />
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
            <div>
              <EmptyState
                testId="users-empty-state"
                icon={UsersRound}
                title={
                  hasActiveUserFilters(usersList.query)
                    ? 'Không tìm thấy người dùng phù hợp với bộ lọc hiện tại.'
                    : USERS_EMPTY_STATE_TEXT
                }
                description={
                  hasActiveUserFilters(usersList.query)
                    ? 'Xóa bộ lọc để xem lại danh sách nhân viên.'
                    : 'Mời nhân viên để cấp vai trò và phạm vi làm việc.'
                }
                action={
                  hasActiveUserFilters(usersList.query) ? (
                    <button
                      type="button"
                      className="btn-secondary"
                      data-testid="users-clear-filters"
                      onClick={handleResetFilters}
                    >
                      Xóa lọc
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!!limitMsg}
                      onClick={() => setIsInviteOpen(true)}
                    >
                      Mời nhân viên
                    </button>
                  )
                }
              />
            </div>
          ) : (
            /* Populated Table State */
            <SectionCard
              title="Danh sách nhân viên"
              description="Vai trò, phạm vi làm việc và trạng thái tài khoản."
              flush
            >
              <div className="min-w-0 overflow-x-auto">
                <table
                  className="w-full text-left text-sm max-lg:block max-lg:[&_tbody]:block max-lg:[&_td]:min-w-0 max-lg:[&_td]:border-0! max-lg:[&_td]:p-0"
                  data-testid="users-table"
                >
                  <thead className={bulkOn ? 'max-lg:block' : 'max-lg:sr-only'}>
                    <tr className="bg-(--bg-subtle) border-b border-(--border-subtle) text-(--text-secondary) text-xs">
                      {bulkOn && (
                        <th className="py-3 px-3.5 lg:w-10 whitespace-nowrap text-left">
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            aria-label="Chọn tất cả người dùng"
                            id="staff-select-page"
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
                          <label htmlFor="staff-select-page" className="ml-2 lg:hidden">
                            Chọn cả trang
                          </label>
                        </th>
                      )}
                      {tableColumns.map((column) => (
                        <th
                          key={column}
                          scope="col"
                          className={`max-lg:sr-only py-3 px-3 align-bottom whitespace-normal! ${
                            column === 'role' ? roleColumnClass : ''
                          }`}
                        >
                          <span className="clamp-2" title={USER_TABLE_LABELS[column]}>
                            {USER_TABLE_LABELS[column]}
                          </span>
                        </th>
                      ))}
                      <th className="max-lg:sr-only py-3 px-3 text-left whitespace-nowrap">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {users.map((u: any) => {
                      const userStores: string[] = u.store_scopes || u.assigned_stores || [];
                      const userWarehouses: string[] = u.warehouse_scopes || [];
                      const userCarriers: string[] = u.carrier_account_scopes || [];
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
                      const roleLabel = displayUserRole(u.role, u.custom_role?.name);

                      const cells = {
                        identity: (
                          <td
                            key="identity"
                            className="max-lg:col-span-2 max-lg:order-first py-3 px-3"
                          >
                            <div className="flex min-w-40 items-center gap-2">
                              <div className="flex size-8 rounded-full bg-(--surface-brand) text-(--surface-brand-text) items-center justify-center font-bold text-sm shrink-0">
                                {u.full_name ? u.full_name.charAt(0).toUpperCase() : '?'}
                              </div>
                              {/* Two lines at most (DESIGN.md): name and role, then the contact,
                                  each truncated with the full text in a tooltip. */}
                              <div className="min-w-0">
                                <span
                                  className="block truncate text-sm"
                                  title={
                                    showRoleWithIdentity
                                      ? `${u.full_name} · ${roleLabel}`
                                      : u.full_name
                                  }
                                >
                                  <strong className="text-(--text-primary) font-semibold">
                                    {u.full_name}
                                  </strong>
                                  {showRoleWithIdentity && (
                                    <span className="2xl:hidden">
                                      <span aria-hidden="true" className="text-(--text-secondary)">
                                        {' · '}
                                      </span>
                                      <span className="font-medium text-(--text-secondary)">
                                        {roleLabel}
                                      </span>
                                    </span>
                                  )}
                                </span>
                                <span
                                  className="block truncate text-xs text-(--text-secondary)"
                                  title={u.email || u.phone || 'Chưa cập nhật'}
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
                            className={`py-3 px-3 whitespace-nowrap ${showRoleWithIdentity ? 'max-lg:hidden!' : ''} ${roleColumnClass}`}
                          >
                            <span className="text-sm font-medium">{roleLabel}</span>
                          </td>
                        ),
                        store_scopes: (
                          <td key="store_scopes" className="px-3 py-3">
                            <span className="block text-xs text-(--text-secondary) lg:hidden">
                              {USER_TABLE_LABELS.store_scopes}
                            </span>
                            {scopeSummary(userStores, 'chi nhánh')}
                          </td>
                        ),
                        warehouse_scopes: (
                          <td key="warehouse_scopes" className="px-3 py-3">
                            <span className="block text-xs text-(--text-secondary) lg:hidden">
                              {USER_TABLE_LABELS.warehouse_scopes}
                            </span>
                            {scopeSummary(userWarehouses, 'kho')}
                          </td>
                        ),
                        carrier_account_scopes: (
                          <td key="carrier_account_scopes" className="px-3 py-3">
                            <span className="block text-xs text-(--text-secondary) lg:hidden">
                              {USER_TABLE_LABELS.carrier_account_scopes}
                            </span>
                            {scopeSummary(userCarriers, 'tài khoản')}
                          </td>
                        ),
                        last_active_at: (
                          <td
                            key="last_active_at"
                            className="py-3 px-3 font-mono text-xs text-slate-600"
                          >
                            <span className="block text-xs font-sans text-(--text-secondary) lg:hidden">
                              Đăng nhập gần nhất
                            </span>
                            {u.last_active_at ? (
                              <span className="block min-w-20">
                                {new Date(u.last_active_at).toLocaleString('vi-VN', {
                                  day: '2-digit',
                                  month: '2-digit',
                                  year: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  timeZone: 'Asia/Ho_Chi_Minh',
                                })}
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
                              className={
                                Object.hasOwn(USER_STATUS_LABEL, normalizedStatus)
                                  ? 'rounded-full'
                                  : 'font-mono text-xs text-(--text-secondary)'
                              }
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
                          <td key="email" className="wrap-anywhere py-3.5 px-4">
                            {u.email || 'Chưa cập nhật'}
                          </td>
                        ),
                        created_at: (
                          <td key="created_at" className="py-3.5 px-4 tabular-nums">
                            <span className="block text-xs text-(--text-secondary) lg:hidden">
                              Ngày tạo
                            </span>
                            {u.created_at
                              ? USER_COLUMN_DATE.format(new Date(u.created_at))
                              : 'Chưa cập nhật'}
                          </td>
                        ),
                      };

                      return (
                        <tr
                          key={u.id}
                          className="border-b border-(--border-subtle) hover:bg-(--bg-subtle) max-lg:grid max-lg:grid-cols-2 max-lg:items-start max-lg:gap-3 max-lg:p-4"
                          data-testid={`user-row-${u.id}`}
                        >
                          {bulkOn && (
                            <td className="max-lg:order-last max-lg:self-center py-3.5 px-4">
                              {isUuid(u.id) && (
                                <input
                                  type="checkbox"
                                  className="h-4 w-4"
                                  aria-label={`Chọn ${u.full_name || u.email || 'nhân viên'}`}
                                  data-testid={`bulk-select-${u.id}`}
                                  checked={bulk.selected.includes(u.id)}
                                  disabled={bulk.frozen}
                                  onChange={(e) => bulk.toggle([u.id], e.target.checked)}
                                />
                              )}
                            </td>
                          )}
                          {tableColumns.map((column) => cells[column])}

                          <td className="max-lg:order-last max-lg:justify-self-end py-2 px-3">
                            <button
                              type="button"
                              popoverTarget={`staff-actions-${u.id}`}
                              aria-label={`Thao tác với ${u.full_name || u.email || 'nhân viên'}`}
                              data-testid={`row-actions-${u.id}`}
                              className="btn-secondary"
                            >
                              <Ellipsis size={16} aria-hidden="true" />
                              <span className="lg:sr-only">Thao tác</span>
                            </button>
                            <div
                              popover="auto"
                              id={`staff-actions-${u.id}`}
                              style={{
                                positionArea: 'block-end span-inline-start',
                                positionTryFallbacks: 'flip-block, flip-inline',
                              }}
                              className="fixed inset-auto w-64 max-w-full rounded-xl border border-(--border-subtle) bg-(--bg-card) p-2 shadow-lg"
                            >
                              <p className="border-b border-(--border-subtle) px-2 py-2 font-semibold">
                                {u.full_name || u.email || 'Nhân viên'}
                              </p>
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(u)}
                                popoverTarget={`staff-actions-${u.id}`}
                                popoverTargetAction="hide"
                                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-(--bg-subtle) disabled:cursor-not-allowed disabled:text-(--text-muted)"
                                aria-label={`Phân quyền cho ${u.full_name || u.email || 'nhân viên'}`}
                                title="Chỉnh sửa thông tin & phân quyền"
                                data-testid={`edit-btn-${u.id}`}
                              >
                                <Sliders className="w-3.5 h-3.5 shrink-0" />
                                Sửa thông tin và vai trò
                              </button>

                              <button
                                type="button"
                                data-testid={`edit-scopes-btn-${u.id}`}
                                onClick={() => handleOpenEdit(u)}
                                aria-label={`Gán phạm vi cho ${u.full_name || u.email || 'nhân viên'}`}
                                title="Gán phạm vi chi nhánh, kho & hãng vận chuyển"
                                popoverTarget={`staff-actions-${u.id}`}
                                popoverTargetAction="hide"
                                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-(--bg-subtle) disabled:cursor-not-allowed disabled:text-(--text-muted)"
                              >
                                <Building2 className="w-4 h-4 shrink-0" />
                                Gán phạm vi
                              </button>

                              {normalizedStatus === 'ACTIVE' && (
                                <button
                                  type="button"
                                  disabled={isCurrentActor || isSoleActiveOwner}
                                  aria-label={`Tạm dừng ${u.full_name || u.email || 'nhân viên'}`}
                                  title={
                                    isCurrentActor
                                      ? 'Bạn không thể tự tạm dừng tài khoản của chính mình'
                                      : isSoleActiveOwner
                                        ? 'Không thể tạm dừng chủ sở hữu duy nhất còn hoạt động của cửa hàng'
                                        : 'Tạm dừng tài khoản người dùng'
                                  }
                                  onClick={() => handleOpenSuspend(u)}
                                  popoverTarget={`staff-actions-${u.id}`}
                                  popoverTargetAction="hide"
                                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-(--bg-subtle) disabled:cursor-not-allowed disabled:text-(--text-muted)"
                                  data-testid={`suspend-btn-${u.id}`}
                                >
                                  <ShieldAlert className="w-4 h-4 shrink-0" />
                                  Tạm dừng
                                </button>
                              )}

                              {normalizedStatus === 'SUSPENDED' && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenActivate(u)}
                                  aria-label={`Kích hoạt ${u.full_name || u.email || 'nhân viên'}`}
                                  popoverTarget={`staff-actions-${u.id}`}
                                  popoverTargetAction="hide"
                                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-(--bg-subtle) disabled:cursor-not-allowed disabled:text-(--text-muted)"
                                  title="Kích hoạt lại tài khoản người dùng"
                                  data-testid={`activate-btn-${u.id}`}
                                >
                                  <RotateCcw className="w-4 h-4 shrink-0" />
                                  Kích hoạt lại
                                </button>
                              )}

                              {normalizedStatus !== 'DISABLED' && (
                                <button
                                  type="button"
                                  disabled={isCurrentActor || isSoleActiveOwner}
                                  aria-label={`Vô hiệu hóa ${u.full_name || u.email || 'nhân viên'}`}
                                  title={
                                    isCurrentActor
                                      ? 'Bạn không thể tự vô hiệu hóa tài khoản của chính mình'
                                      : isSoleActiveOwner
                                        ? 'Không thể vô hiệu hóa chủ sở hữu duy nhất còn hoạt động của cửa hàng'
                                        : 'Vô hiệu hóa vĩnh viễn tài khoản người dùng'
                                  }
                                  onClick={() => handleOpenDeactivate(u)}
                                  popoverTarget={`staff-actions-${u.id}`}
                                  popoverTargetAction="hide"
                                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-(--bg-subtle) disabled:cursor-not-allowed disabled:text-(--text-muted)"
                                  data-testid={`deactivate-btn-${u.id}`}
                                >
                                  <Trash2 className="w-4 h-4 shrink-0" />
                                  Vô hiệu hóa
                                </button>
                              )}

                              {!isCurrentActor && isUuid(u.id) && (
                                <button
                                  type="button"
                                  disabled={!!mfaReset.locked}
                                  aria-label={`Đặt lại MFA cho ${u.full_name || u.email || 'nhân viên'}`}
                                  title={
                                    mfaReset.locked
                                      ? 'Đặt lại MFA đã bị khóa trong phiên này'
                                      : 'Đặt lại xác thực hai yếu tố (MFA)'
                                  }
                                  onClick={() =>
                                    mfaReset.open({
                                      id: u.id,
                                      name: String(u.full_name || u.email || 'Nhân viên'),
                                    })
                                  }
                                  popoverTarget={`staff-actions-${u.id}`}
                                  popoverTargetAction="hide"
                                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-(--bg-subtle) disabled:cursor-not-allowed disabled:text-(--text-muted)"
                                  data-testid={`mfa-reset-btn-${u.id}`}
                                >
                                  <Key className="w-4 h-4 shrink-0" />
                                  Đặt lại xác thực hai yếu tố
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
              {!isFixtureMode && (
                <div className="px-4 pb-3">
                  <UserListPager
                    query={usersList.query}
                    total={serverTotal}
                    busy={usersLoading}
                    onChange={usersList.setQuery}
                  />
                </div>
              )}
            </SectionCard>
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
          {isUsersForbidden ? (
            <UserListForbiddenPanel
              heading={USERS_FORBIDDEN_TEXT}
              saved={false}
              correlationId={null}
            />
          ) : (
            <>
              <SectionCard
                title="Lời mời nhân viên"
                description="Theo dõi và quản lý lời mời vào cửa hàng."
                actions={
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={invitationsLoading}
                    onClick={() => void fetchInvitations()}
                    aria-label="Làm mới danh sách lời mời"
                  >
                    <RefreshCw size={16} aria-hidden="true" />
                    Làm mới
                  </button>
                }
                flush
              >
                <div
                  role="group"
                  aria-label="Lọc lời mời theo trạng thái"
                  className="flex gap-1 overflow-x-auto border-b border-(--border-subtle) px-4"
                >
                  {[{ value: 'ALL', label: 'Tất cả' }, ...INVITATION_STATUSES].map(
                    ({ value, label }) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={invitationsStatusFilter === value}
                        onClick={() => setInvitationsStatusFilter(value)}
                        className="shrink-0 border-b-2 border-transparent px-2 py-2 text-sm text-(--text-secondary) aria-pressed:border-(--primary) aria-pressed:text-(--surface-brand-text)"
                      >
                        {label}
                        {value === 'PENDING' && pendingInviteCount !== null && (
                          <span className="ml-1 rounded-full bg-(--bg-subtle) px-1.5 text-xs tabular-nums">
                            {pendingInviteCount}
                          </span>
                        )}
                      </button>
                    )
                  )}
                </div>
                {invitationsError && (
                  <div role="alert">
                    <EmptyState
                      variant="plain"
                      icon={AlertCircle}
                      title="Không thể hoàn tất thao tác"
                      description={invitationsError}
                      action={
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void fetchInvitations()}
                        >
                          {INVITATIONS_RETRY_LABEL}
                        </button>
                      }
                    >
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setInvitationsError(null)}
                      >
                        Đóng thông báo
                      </button>
                    </EmptyState>
                  </div>
                )}
                {invitationsLoading ? (
                  <div role="status" className="space-y-3 p-4">
                    <span>Đang tải lời mời…</span>
                    <div className="h-12 animate-pulse rounded bg-(--bg-subtle)" />
                  </div>
                ) : invitations.length > 0 ? (
                  <table className="w-full text-left text-sm max-lg:block max-lg:[&_tbody]:block max-lg:[&_tr]:block max-lg:[&_td]:block max-lg:[&_td]:border-0! max-lg:[&_td]:px-4 max-lg:[&_td]:py-1">
                    <thead className="bg-(--bg-subtle) text-xs text-(--text-secondary) max-lg:sr-only">
                      <tr>
                        {[
                          'Người nhận',
                          'Vai trò',
                          'Phạm vi',
                          'Trạng thái',
                          'Hết hạn',
                          'Thao tác',
                        ].map((label) => (
                          <th scope="col" key={label} className="px-3 py-3">
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {invitations.map((inv) => {
                        const status = INVITATION_STATUSES.find(
                          (option) => option.value === inv.status
                        );
                        const pending = inv.status === 'PENDING';
                        const resend = isInvitationResendable(inv.status, inv.consumed_at);
                        const actionsId = 'invitation-actions-' + inv.id;
                        return (
                          <tr
                            key={inv.id}
                            className="border-b border-(--border-subtle) max-lg:py-3"
                          >
                            <td className="wrap-anywhere px-3 py-3">
                              <strong>{inv.email || inv.phone}</strong>
                              <div className="text-xs text-(--text-secondary)">
                                Ngày tạo {USER_COLUMN_DATE.format(new Date(inv.created_at))}
                              </div>
                            </td>
                            <td className="px-3 py-3">{displayUserRole(inv.role)}</td>
                            <td className="px-3 py-3">
                              <div>Chi nhánh · {scopeSummary(inv.store_scopes, 'chi nhánh')}</div>
                              <div>Kho · {scopeSummary(inv.warehouse_scopes, 'kho')}</div>
                            </td>
                            <td className="px-3 py-3">
                              {status ? (
                                <StatusBadge label={status.label} tone={status.tone} />
                              ) : (
                                <code className="text-xs text-(--text-secondary)">
                                  {inv.status}
                                </code>
                              )}
                            </td>
                            <td className="px-3 py-3 tabular-nums">
                              <span className="lg:sr-only">Hết hạn </span>
                              {USER_COLUMN_DATE.format(new Date(inv.expires_at))}
                              <div className="text-xs text-(--text-secondary)">
                                {new Date(inv.expires_at).toLocaleTimeString('vi-VN', {
                                  timeZone: 'Asia/Ho_Chi_Minh',
                                })}
                              </div>
                            </td>
                            <td className="px-3 py-3">
                              {(resend || pending) && (
                                <>
                                  <button
                                    type="button"
                                    className="btn-secondary"
                                    disabled={actionLoadingId === inv.id}
                                    popoverTarget={actionsId}
                                    aria-label={'Thao tác với lời mời ' + (inv.email || inv.phone)}
                                  >
                                    <Ellipsis size={16} aria-hidden="true" />
                                  </button>
                                  <div
                                    popover="auto"
                                    id={actionsId}
                                    className="fixed inset-0 m-auto w-56 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-2 shadow-lg"
                                  >
                                    {resend && (
                                      <button
                                        type="button"
                                        className="block w-full rounded-md p-2 text-left hover:bg-(--bg-subtle)"
                                        popoverTarget={actionsId}
                                        popoverTargetAction="hide"
                                        onClick={() => void handleResendInvite(inv.id)}
                                      >
                                        Gửi lại
                                      </button>
                                    )}
                                    {pending && (
                                      <button
                                        type="button"
                                        className="block w-full rounded-md p-2 text-left text-(--status-risk-text) hover:bg-(--bg-subtle)"
                                        popoverTarget={actionsId}
                                        popoverTargetAction="hide"
                                        onClick={() => setCancelInviteId(inv.id)}
                                      >
                                        Hủy lời mời
                                      </button>
                                    )}
                                  </div>
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  !invitationsError && (
                    <EmptyState
                      variant="plain"
                      icon={Mail}
                      title={
                        invitationsStatusFilter === 'PENDING'
                          ? INVITATIONS_EMPTY_STATE_TEXT
                          : 'Chưa có lời mời trong danh sách này'
                      }
                      description="Mời nhân viên vào cửa hàng hoặc chọn trạng thái khác để xem lời mời đã gửi."
                      action={
                        invitationsStatusFilter !== 'ALL' ? (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setInvitationsStatusFilter('ALL')}
                          >
                            Xóa lọc
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={!!limitMsg}
                            onClick={() => setIsInviteOpen(true)}
                          >
                            Mời nhân viên
                          </button>
                        )
                      }
                    />
                  )
                )}
              </SectionCard>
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
                <div className="w-9 h-9 rounded-xl bg-(--status-info-bg) text-(--status-info-text) flex items-center justify-center">
                  <Sliders className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
                    Phân quyền và gán phạm vi cho nhân viên
                  </h3>
                  <p className="text-xs text-slate-500 font-mono">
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
                  Họ tên nhân viên <span className="text-rose-500">*</span>:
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
                      value={displayUserRole(editingUser.role)}
                      className="modern-input w-full text-xs font-semibold bg-slate-50 text-slate-600"
                      data-testid="edit-role-readonly"
                    />
                    <p className="mt-1 text-xs text-slate-500">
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
                  Phạm vi tài khoản vận chuyển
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
                      className="rounded text-(--status-info-text)"
                    />
                    <span>Tất cả tài khoản vận chuyển</span>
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
                      <span className="text-xs text-slate-400 block">
                        Phân cách các mã bằng dấu phẩy.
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
                    <p id="owner-removal-body" className="text-xs leading-relaxed">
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
                  <span>Lưu vai trò và phạm vi</span>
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
                    Tạm dừng người dùng
                  </h3>
                  <p className="text-xs text-slate-500 font-mono">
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
                Lý do tạm dừng <span className="text-rose-500">*</span>:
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
                className="btn-danger text-sm flex items-center gap-1.5"
                data-testid="confirm-suspend-btn"
              >
                {mutationLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Tạm dừng tài khoản</span>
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
                    Kích hoạt lại người dùng
                  </h3>
                  <p className="text-xs text-slate-500 font-mono">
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
                className="btn-primary text-sm flex items-center gap-1.5"
                data-testid="confirm-activate-btn"
              >
                {mutationLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Kích hoạt tài khoản</span>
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
                    Vô hiệu hóa tài khoản
                  </h3>
                  <p className="text-xs text-slate-500 font-mono">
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
              <strong className="block text-xs font-bold">Lưu ý quan trọng:</strong>
              <p className="text-xs leading-relaxed">
                Tài khoản sẽ được chuyển sang trạng thái <strong>Vô hiệu hóa</strong>. Toàn bộ các
                phiên làm việc sẽ bị thu hồi và tài khoản sẽ không thể đăng nhập lại.
              </p>
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">
                Lý do vô hiệu hóa (tùy chọn):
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
                className="btn-danger text-sm flex items-center gap-1.5"
                data-testid="confirm-deactivate-btn"
              >
                {mutationLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Vô hiệu hóa tài khoản</span>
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
