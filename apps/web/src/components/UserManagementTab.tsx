'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  UserCheck,
  UserPlus,
  Smartphone,
  Trash2,
  Key,
  CheckCircle2,
  ShieldAlert,
  Shield,
  Store,
  Lock,
  Eye,
  Sliders,
  Check,
  RotateCcw,
  Building2,
  MapPin,
  Plus,
  Edit,
  ChevronRight,
  Filter,
  Layers,
  Mail,
  Phone,
  AlertCircle,
  RefreshCw,
  Loader2,
  Clock,
  Warehouse,
  X,
} from 'lucide-react';
import { RoleItem, UserListItem } from '@shipde/contracts';
import { useAuth } from '@/context/AuthContext';
import { ShellPermissions } from '@/components/shell/AppShell';
import { Sheet } from '@/components/ui/sheet';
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

export const AVAILABLE_WAREHOUSES = [
  { id: 'wh_tanbinh', name: 'Kho Vận Tân Bình (HCM)' },
  { id: 'wh_hanoi', name: 'Kho Hà Nội' },
  { id: 'wh_danang', name: 'Kho Đà Nẵng' },
];

export const DEFAULT_STORES: StoreItem[] = [
  {
    id: 'store_01',
    code: 'HCM-Q3',
    name: 'Chi Nhánh Quận 3 (Trụ Sở Chính)',
    address: '128 Nguyễn Trãi, P.3, Q.5, TP. Hồ Chí Minh',
    phone: '0901234567',
    manager: 'Nguyễn Văn An',
    active_orders_count: 1420,
    status: 'ACTIVE',
  },
  {
    id: 'store_02',
    code: 'HCM-TB',
    name: 'Kho Vận & Cửa Hàng Tân Bình',
    address: '123 Cộng Hòa, P.12, Q. Tân Bình, TP. Hồ Chí Minh',
    phone: '0909876543',
    manager: 'Phạm Văn Kho',
    active_orders_count: 890,
    status: 'ACTIVE',
  },
  {
    id: 'store_03',
    code: 'HN-CG',
    name: 'Chi Nhánh Hà Nội (Cầu Giấy)',
    address: '45 Trần Thái Tông, Cầu Giấy, Hà Nội',
    phone: '0903334444',
    manager: 'Lê Minh Kế Toán',
    active_orders_count: 650,
    status: 'ACTIVE',
  },
  {
    id: 'store_04',
    code: 'DN-HC',
    name: 'Chi Nhánh Đà Nẵng (Hải Châu)',
    address: '88 Nguyễn Văn Linh, Hải Châu, Đà Nẵng',
    phone: '0905556666',
    manager: 'Trần Thị Hoa',
    active_orders_count: 320,
    status: 'ACTIVE',
  },
];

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

export interface StoreItem {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  manager: string;
  active_orders_count: number;
  status: 'ACTIVE' | 'INACTIVE';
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
    if (d && d.field) {
      const baseField = d.field.replace(/\[\d+\]$/, '');
      const msg = d.message || errorData?.error?.message || errorData?.message || fallbackMessage;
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
  initialActiveSubTab?: 'matrix' | 'stores' | 'members' | 'devices' | 'invitations';
  initialSubTab?: 'matrix' | 'stores' | 'members' | 'devices' | 'invitations';
}

export const UserManagementTab: React.FC<UserManagementTabProps> = (props = {}) => {
  const { token, user, logout } = useAuth();
  // FEAT-AUTH-05 B2: admin reset of another user's lost MFA factor (BR-AUTH-19).
  const mfaReset = useAdminMfaReset(token, logout);
  const [activeSubTab, setActiveSubTab] = useState<
    'matrix' | 'stores' | 'members' | 'devices' | 'invitations'
  >(props.initialActiveSubTab ?? props.initialSubTab ?? 'members');
  const [isInviteOpen, setIsInviteOpen] = useState(false);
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
    } catch (err: any) {
      setInvitationsError(err.message || 'Lỗi kết nối khi tải lời mời');
    } finally {
      setInvitationsLoading(false);
    }
  }, [token, invitationsStatusFilter, isForbidden]);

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
  // FEAT-COM-02 (event audit 08/12, P2): "Tìm" with nothing typed explains itself instead of
  // doing nothing.
  const [searchHint, setSearchHint] = useState<string | null>(null);
  const [stores, setStores] = useState<StoreItem[]>(DEFAULT_STORES);

  // Modal new store state
  const [isNewStoreModalOpen, setIsNewStoreModalOpen] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreCode, setNewStoreCode] = useState('');
  const [newStoreAddress, setNewStoreAddress] = useState('');
  const [newStorePhone, setNewStorePhone] = useState('0908889999');

  // Modal edit user state
  const [editingUser, setEditingUser] = useState<any | null>(props.initialEditingUser ?? null);
  const [editFullName, setEditFullName] = useState<string>(
    props.initialEditingUser?.full_name || ''
  );
  const [editRole, setEditRole] = useState<string>(props.initialEditingUser?.role || 'OPS_CSKH');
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
      props.initialScopeErrorBody?.error?.message ??
      props.initialScopeErrorBody?.message ??
      null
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
  const roleColumnClass = showRoleWithIdentity ? 'hidden md:table-cell' : '';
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
    if (isSearchTooLong(searchInput)) {
      setSearchError(`Từ khóa tìm kiếm tối đa ${MAX_SEARCH_LENGTH} ký tự.`);
      return;
    }
    setSearchError(null);
    const trimmed = searchInput.trim();
    if (!trimmed && !usersList.query.search) {
      setSearchHint('Nhập tên, email hoặc số điện thoại để tìm.');
      return;
    }
    setSearchHint(null);
    if (trimmed !== usersList.query.search) {
      usersList.setQuery({ search: trimmed });
    }
  };

  const handleClearSearch = () => {
    setSearchInput('');
    setSearchError(null);
    if (!isFixtureMode && usersList.query.search !== '') {
      usersList.setQuery({ search: '' });
    }
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setSearchError(null);
    if (!isFixtureMode) {
      usersList.setQuery({
        role: DEFAULT_QUERY.role,
        status: DEFAULT_QUERY.status,
        search: DEFAULT_QUERY.search,
      });
    }
  };

  const handleOpenEdit = (u: any) => {
    const canonicalRole = EDIT_ROLE_OPTIONS.some((r) => r.value === u.role) ? u.role : 'OPS_CSKH';
    setEditingUser(u);
    setEditFullName(u.full_name || '');
    setEditRole(canonicalRole);
    setEditStoreScopes(u.store_scopes || u.assigned_stores || []);
    setEditWarehouseScopes(u.warehouse_scopes || []);
    setEditCarrierScopes(u.carrier_account_scopes || []);
    setEditError(null);
    setScopeSaveError(null);
    setFieldErrors({});
  };

  const handleSaveUserPermissions = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;

    if (!editFullName || editFullName.trim().length === 0) {
      setEditError('Họ và tên không được để trống');
      setFieldErrors({ full_name: 'Họ và tên không được để trống' });
      return;
    }

    setMutationLoading(true);
    setScopeSaveLoading(true);
    setEditError(null);
    setScopeSaveError(null);
    setFieldErrors({});

    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

      // 1. Save scopes to dedicated scopes endpoint (PATCH /api/v1/users/:id/scopes) (AC-RBAC-02-20)
      const scopesRes = await fetch(`${apiBase}/api/v1/users/${editingUser.id}/scopes`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          store_scopes: editStoreScopes,
          warehouse_scopes: editWarehouseScopes,
          carrier_account_scopes: editCarrierScopes,
        }),
      });

      if (!scopesRes.ok) {
        const errorData = await scopesRes.json().catch(() => ({}));
        const msg =
          errorData.error?.message || errorData.message || 'Không thể cập nhật phạm vi quyền hạn';
        setScopeSaveError(msg);

        // Map field validation errors from canonical error body's fields array (AC-RBAC-02-20)
        const map = mapCanonicalFieldErrors(errorData, msg);
        if (Object.keys(map).length > 0) {
          setFieldErrors(map);
        }
        return;
      }

      // 2. Save user profile & role to PATCH /api/v1/users/:id
      const userRes = await fetch(`${apiBase}/api/v1/users/${editingUser.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          full_name: editFullName.trim(),
          ...(editRole !== editingUser.role && { role: editRole }),
          store_scopes: editStoreScopes,
          warehouse_scopes: editWarehouseScopes,
          carrier_account_scopes: editCarrierScopes,
        }),
      });

      if (!userRes.ok) {
        const errorData = await userRes.json().catch(() => ({}));
        const msg =
          errorData.error?.message ||
          errorData.message ||
          'Không thể cập nhật thông tin người dùng';
        setEditError(msg);
        const map = mapCanonicalFieldErrors(errorData, msg);
        if (Object.keys(map).length > 0) {
          setFieldErrors(map);
        }
        return;
      }

      // Success toast only after 200 OK
      setToastMessage(USERS_SCOPE_SUCCESS_TOAST);
      setEditingUser(null);
      refreshUsers(true);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err: any) {
      setScopeSaveError(err.message || 'Lỗi khi cập nhật phạm vi quyền hạn');
      setEditError(err.message || 'Lỗi khi cập nhật người dùng');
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

  // Modal new store state

  // Live dynamic RBAC Roles state from GET /api/v1/roles (Finding 10 / SCR-USR-01)
  const [liveRoles, setLiveRoles] = useState<RoleItem[]>([]);
  const [matrixLoading, setMatrixLoading] = useState<boolean>(false);
  const [matrixError, setMatrixError] = useState<string | null>(null);

  // RBAC Granular Matrix State with Canonical Permission Codes (Finding 4 / Round 7 / BR-RBAC-06 / SCR-USR-01)
  const [permissionsMatrix] = useState([
    {
      id: 'p_pii',
      code: 'pii:unmask',
      name: 'Mở che thông tin khách hàng (PII)',
      feature: 'Mở che thông tin khách hàng (PII)',
      rule: 'BR-42 · Ghi nhật ký Audit Trail bất biến khi xem SĐT/địa chỉ',
    },
    {
      id: 'p_reattempt',
      code: 'shipment:cancel_redeliver',
      name: 'Hủy đơn và yêu cầu giao lại',
      feature: 'Hủy đơn và yêu cầu giao lại (Cứu đơn)',
      rule: 'CN-10 · L2 Execute / L1 Assist cứu đơn & giao lại',
    },
    {
      id: 'p_discrepancy',
      code: 'reconciliation:approve_rate_policy',
      name: 'Phê duyệt chính sách đối soát',
      feature: 'Phê duyệt chính sách đối soát',
      rule: 'Phê duyệt 2 lớp (người duyệt tách biệt người tạo)',
    },
    {
      id: 'p_close_period',
      code: 'reconciliation:run_review_audit',
      name: 'Chạy và đối chiếu kiểm toán',
      feature: 'Chạy và đối chiếu kiểm toán',
      rule: 'BR-11 / D1-D7 · Kích hoạt khớp 6 quy tắc và rà soát sai lệch cước/COD',
    },
    {
      id: 'p_return_scan',
      code: 'shipment:receive_return',
      name: 'Nhận hàng hoàn và quét bằng chứng',
      feature: 'Nhận hàng hoàn và quét bằng chứng',
      rule: 'BR-40 / BR-36 · Quét hoàn ngoại tuyến SQLite & đối soát kiện trả',
    },
    {
      id: 'p_api_config',
      code: 'iam:shop_config',
      name: 'Cấu hình cửa hàng',
      feature: 'Cấu hình cửa hàng',
      rule: 'BR-51 · Quyền quản trị kết nối Shop và biểu phí',
    },
    {
      id: 'p_export_ledgers',
      code: 'reconciliation:allocate_bank_receipt',
      name: 'Phân bổ dòng tiền thực nhận',
      feature: 'Phân bổ dòng tiền thực nhận',
      rule: 'BR-45 · Khớp số tiền ngân hàng thực nhận vào kỳ đối soát',
    },
  ]);

  // Fetch live roles from GET /api/v1/roles (Finding 10)
  const fetchLiveRoles = useCallback(async () => {
    setMatrixLoading(true);
    setMatrixError(null);
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_token') : null;
      const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${API_BASE}/api/v1/roles`, { headers });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.error?.message || 'Không thể tải danh sách vai trò từ máy chủ');
      }
      const json = await res.json();
      if (json?.data?.roles) {
        setLiveRoles(json.data.roles);
      }
    } catch (err: any) {
      setMatrixError(err.message || 'Lỗi kết nối khi đồng bộ vai trò từ máy chủ');
    } finally {
      setMatrixLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeSubTab === 'matrix') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- initial live roles fetch
      void fetchLiveRoles();
    }
  }, [activeSubTab, fetchLiveRoles]);

  // Active Device Sessions
  const [deviceSessions, setDeviceSessions] = useState([
    {
      id: 'dev_01',
      user_name: 'Nguyễn Văn An (Chủ Shop)',
      device_name: 'MacBook Pro 16" (macOS 15.1 · Chrome 128)',
      store_scope: 'Toàn hệ thống (4 Chi nhánh)',
      ip_address: '118.69.182.10',
      location: 'Quận 1, TP. Hồ Chí Minh',
      last_active: 'Đang hoạt động',
      is_current: true,
    },
    {
      id: 'dev_02',
      user_name: 'Trần Thị Hoa (CSKH)',
      device_name: 'Windows 11 PC (Edge 127)',
      store_scope: 'Chi Nhánh Quận 3 & Đà Nẵng',
      ip_address: '14.232.208.45',
      location: 'Quận 3, TP. Hồ Chí Minh',
      last_active: '12 phút trước',
      is_current: false,
    },
    {
      id: 'dev_03',
      user_name: 'Phạm Văn Kho (Thủ Kho)',
      device_name: 'PDA Máy Quét Honeywell EDA51 (Android 11)',
      store_scope: 'Kho Vận Tân Bình',
      ip_address: '115.78.14.92',
      location: 'Tân Bình, TP. Hồ Chí Minh',
      last_active: '35 phút trước (Offline Sync)',
      is_current: false,
    },
  ]);

  const handleRevokeDevice = (deviceId: string, userName: string) => {
    setDeviceSessions((prev) => prev.filter((d) => d.id !== deviceId));
    setToastMessage(
      `Đã thu hồi quyền truy cập của thiết bị [${userName}]. Mọi lệnh quét ngoại tuyến từ máy này sẽ bị từ chối.`
    );
    setTimeout(() => setToastMessage(null), 5000);
  };

  const handleCreateStore = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStoreName || !newStoreCode) return;

    const newStore: StoreItem = {
      id: `store_${Date.now().toString().slice(-4)}`,
      code: newStoreCode.toUpperCase(),
      name: newStoreName,
      address: newStoreAddress,
      phone: newStorePhone,
      manager: 'Nguyễn Văn An',
      active_orders_count: 0,
      status: 'ACTIVE',
    };

    setStores((prev) => [...prev, newStore]);
    setIsNewStoreModalOpen(false);
    setNewStoreName('');
    setNewStoreCode('');
    setNewStoreAddress('');
    setToastMessage(`Đã thêm chi nhánh mới [${newStore.name}].`);
    setTimeout(() => setToastMessage(null), 4000);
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

      {/* Header Bar */}
      <div className="modern-card p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Shield className="w-5 h-5 text-blue-600 shrink-0" />
              Quản lý nhân sự & phân quyền cửa hàng
            </h2>
            <span className="badge-ok text-xs">Phê duyệt 2 lớp</span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Phân quyền chi tiết theo từng người dùng, giới hạn phạm vi truy cập theo chi nhánh/kho,
            và thu hồi thiết bị từ xa
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setIsNewStoreModalOpen(true)}
            className="btn-secondary text-xs"
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>+ Thêm Chi Nhánh</span>
          </button>
          <button
            type="button"
            onClick={() => setIsInviteOpen(true)}
            disabled={Boolean(isUsersForbidden)}
            className={`btn-primary text-xs ${isUsersForbidden ? 'opacity-50 cursor-not-allowed' : ''}`}
            title={isUsersForbidden ? 'Bạn không có quyền mời thành viên mới' : ''}
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>+ Mời Thành Viên Mới</span>
          </button>
        </div>
      </div>

      {/* 5-SubTab Navigation */}
      <div className="flex border-b border-slate-200 space-x-2 text-xs font-bold overflow-x-auto">
        {[
          {
            id: 'members',
            label: '1. Phân Quyền Nhân Viên & Cửa Hàng',
            icon: UserCheck,
            count: serverTotal ?? undefined,
          },
          {
            id: 'invitations',
            label: '2. Lời mời đội ngũ',
            icon: Mail,
            count: invitations.length,
          },
          {
            id: 'stores',
            label: '3. Quản Lý Cửa Hàng / Chi Nhánh',
            icon: Store,
            count: stores.length,
          },
          { id: 'matrix', label: '4. Ma trận quyền nghiệp vụ', icon: Sliders },
          {
            id: 'devices',
            label: '5. Phiên thiết bị & thu hồi từ xa',
            icon: Smartphone,
            count: deviceSessions.length,
          },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id as any)}
              className={`px-4 py-2.5 border-b-2 flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
                isActive
                  ? 'border-blue-600 text-blue-600 bg-blue-50/50 rounded-t-lg'
                  : 'border-transparent text-slate-600 hover:text-slate-800'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold tabular-nums ${isActive ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}`}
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
        <div className="space-y-4">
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
                usersList.setQuery(view.query);
              }}
              onSessionExpired={logout}
            />
          )}
          {/* Search, Filter and Actions Toolbar */}
          {!isUsersForbidden && (
            <div className="modern-card p-4 bg-slate-50/60 space-y-2">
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
                            : searchHint
                              ? 'user-search-hint'
                              : undefined
                        }
                        onChange={(e) => {
                          const next = e.target.value;
                          setSearchInput(next);
                          if (next.trim()) setSearchHint(null);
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
                className={searchHint ? 'text-xs text-(--text-secondary)' : 'sr-only'}
              >
                {searchHint}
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
                  <h4 className="font-bold text-sm text-slate-800">{USERS_FORBIDDEN_TEXT}</h4>
                  <p className="text-xs text-slate-600 max-w-md mx-auto">
                    Tài khoản của bạn ({user?.role || 'Người dùng'}) không có quyền Quản lý người
                    dùng và vai trò (Manage users/roles - yêu cầu quyền{' '}
                    <code>iam:manage_users</code>). Vui lòng liên hệ Chủ cửa hàng (OWNER) để được
                    cấp quyền.
                  </p>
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
            <div
              className="modern-card p-12 text-center bg-slate-50 border border-slate-200 rounded-xl space-y-3"
              data-testid="users-empty-state"
            >
              <UserCheck className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-xs text-slate-600 font-medium" data-testid="users-empty-text">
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
                          className={`py-3 px-3 whitespace-nowrap ${
                            column === 'identity'
                              ? 'sticky left-0 z-20 bg-slate-100 border-r border-slate-200'
                              : column === 'role'
                                ? roleColumnClass
                                : ''
                          }`}
                        >
                          {USER_TABLE_LABELS[column]}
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
                            className="py-3 px-3 sticky left-0 z-10 bg-white group-hover:bg-orange-50 border-r border-slate-200 md:whitespace-nowrap"
                          >
                            <div className="flex w-32 items-center gap-2.5 md:w-auto md:min-w-44">
                              <div className="hidden w-8 h-8 rounded-full bg-orange-50 border border-orange-200 text-orange-700 items-center justify-center font-bold text-xs shrink-0 md:flex">
                                {u.full_name ? u.full_name.charAt(0).toUpperCase() : '?'}
                              </div>
                              <div className="min-w-0 wrap-anywhere">
                                <strong className="text-slate-900 text-xs font-semibold block">
                                  {u.full_name}
                                </strong>
                                {showRoleWithIdentity && (
                                  <span className="block text-xs font-medium text-slate-700 md:hidden">
                                    {roleLabel}
                                  </span>
                                )}
                                <span className="font-mono text-xs text-slate-500">
                                  {u.email || u.phone || 'Chưa cập nhật'}
                                </span>
                              </div>
                            </div>
                          </td>
                        ),
                        role: (
                          <td
                            key="role"
                            className={`py-3.5 px-4 whitespace-nowrap ${roleColumnClass}`}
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
                          <td key="store_scopes" className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex flex-wrap gap-1">
                              {isAllStores ? (
                                <span className="px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 font-semibold text-xs inline-flex items-center gap-1 whitespace-nowrap">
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
                          <td key="warehouse_scopes" className="py-3.5 px-4 whitespace-nowrap">
                            <div className="flex flex-wrap gap-1">
                              {isAllWarehouses ? (
                                <span className="px-2 py-0.5 rounded-md bg-purple-50 border border-purple-200 text-purple-700 font-semibold text-xs inline-flex items-center gap-1 whitespace-nowrap">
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
                          <td
                            key="carrier_account_scopes"
                            className="py-3.5 px-4 whitespace-nowrap"
                          >
                            <div className="flex flex-wrap gap-1">
                              {isAllCarriers ? (
                                <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold text-xs inline-flex items-center gap-1 whitespace-nowrap">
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
                            className="py-3.5 px-4 font-mono text-xs text-slate-600 whitespace-nowrap"
                          >
                            {u.last_active_at ? (
                              new Date(u.last_active_at).toLocaleString('vi-VN')
                            ) : (
                              <span className="font-sans text-slate-500 italic">
                                Chưa hoạt động
                              </span>
                            )}
                          </td>
                        ),
                        status: (
                          <td key="status" className="py-3.5 px-4 whitespace-nowrap">
                            {normalizedStatus === 'ACTIVE' ? (
                              <span
                                className="badge-ok inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-emerald-50 text-emerald-700 border border-emerald-200"
                                data-testid={`status-badge-${u.id}`}
                              >
                                Hoạt động
                              </span>
                            ) : normalizedStatus === 'SUSPENDED' ? (
                              <span
                                className="badge-warn inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-amber-50 text-amber-700 border border-amber-200"
                                data-testid={`status-badge-${u.id}`}
                              >
                                Tạm ngưng
                              </span>
                            ) : normalizedStatus === 'DISABLED' ? (
                              <span
                                className="badge-danger inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-rose-50 text-rose-700 border border-rose-200"
                                data-testid={`status-badge-${u.id}`}
                              >
                                Vô hiệu hóa
                              </span>
                            ) : normalizedStatus === 'PENDING_VERIFICATION' ? (
                              <span
                                className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-slate-100 text-slate-600 border border-slate-200"
                                data-testid={`status-badge-${u.id}`}
                              >
                                Chờ xác thực
                              </span>
                            ) : normalizedStatus === 'INVITED' ? (
                              <span
                                className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-sky-50 text-sky-700 border border-sky-200"
                                data-testid={`status-badge-${u.id}`}
                              >
                                Đã mời
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-slate-100 text-slate-600 border border-slate-200"
                                data-testid={`status-badge-${u.id}`}
                              >
                                {normalizedStatus}
                              </span>
                            )}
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
                                <span>Phân quyền</span>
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
        <div className="space-y-4">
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

      {/* SUBTAB 2: STORES / BRANCHES MANAGEMENT */}
      {activeSubTab === 'stores' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {stores.map((store) => (
              <div
                key={store.id}
                className="modern-card p-5 space-y-3 flex flex-col justify-between"
              >
                <div className="space-y-2">
                  <div className="flex justify-between items-start">
                    <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                      {store.code}
                    </span>
                    <span className="badge-ok text-[10px]">Đang hoạt động</span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{store.name}</h4>
                  <div className="space-y-1 text-xs text-slate-500">
                    <p className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">{store.address}</span>
                    </p>
                    <p className="flex items-center gap-1.5 font-mono text-[11px]">
                      <span>Hotline: {store.phone}</span>
                    </p>
                    <p className="text-slate-600">
                      Quản lý: <strong>{store.manager}</strong>
                    </p>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 flex justify-between items-center text-xs">
                  <span className="text-slate-500">Đơn hàng active:</span>
                  <strong className="font-mono text-slate-900 font-bold">
                    {store.active_orders_count.toLocaleString()} đơn
                  </strong>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SUBTAB 3: RBAC MATRIX */}
      {activeSubTab === 'matrix' && (
        <div className="space-y-4">
          <div className="modern-card p-4 bg-slate-50/70 border border-slate-200 text-xs flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-bold text-slate-900">
                <ShieldAlert className="w-4 h-4 text-blue-600" />
                <span>Bảo Vệ Tính Toàn Vẹn Quyền Hạn (Invariants Guard)</span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                Hệ thống thực thi nguyên tắc phân chia trách nhiệm (Segregation of Duties). Quy tắc{' '}
                <strong>Phê duyệt 2 lớp</strong> khóa cứng không cho phép vai trò CSKH tự duyệt sai
                lệch đối soát tài chính nhằm phòng ngừa gian lận.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void fetchLiveRoles()}
                disabled={matrixLoading}
                className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5 text-slate-700 bg-white border border-slate-300 hover:bg-slate-50"
                title="Tải lại ma trận quyền từ API /roles"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${matrixLoading ? 'animate-spin' : ''}`} />
                <span>Đồng bộ Live</span>
              </button>
              <Link
                href="/settings/roles"
                className="btn-secondary text-xs py-1.5 px-3 whitespace-nowrap flex items-center gap-1.5 font-semibold text-blue-600 hover:text-blue-700 bg-white border border-blue-200 shadow-sm"
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>Quản Lý Vai Trò Cửa Hàng →</span>
              </Link>
            </div>
          </div>

          {matrixLoading && liveRoles.length === 0 ? (
            <div className="modern-card p-8 flex flex-col items-center justify-center gap-3 text-slate-500 text-xs">
              <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
              <span className="font-medium">
                Đang tải ma trận phân quyền từ máy chủ (GET /roles)...
              </span>
              <div className="w-full max-w-md space-y-2 pt-2 animate-pulse">
                <div className="h-4 bg-slate-200 rounded w-3/4 mx-auto" />
                <div className="h-4 bg-slate-100 rounded w-1/2 mx-auto" />
              </div>
            </div>
          ) : matrixError && liveRoles.length === 0 ? (
            <div className="modern-card p-6 bg-rose-50 border border-rose-200 text-rose-700 text-xs flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                <div>
                  <p className="font-bold">Không thể tải dữ liệu phân quyền</p>
                  <p className="text-[11px] text-rose-600">{matrixError}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void fetchLiveRoles()}
                className="btn-secondary text-xs py-1.5 px-3 bg-white border border-rose-300 text-rose-700 hover:bg-rose-100 font-semibold"
              >
                Thử lại
              </button>
            </div>
          ) : liveRoles.length === 0 ? (
            <div className="modern-card p-8 text-center text-slate-500 text-xs space-y-3">
              <ShieldAlert className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="font-semibold text-slate-700">
                Chưa có vai trò nào được cấu hình từ máy chủ
              </p>
              <button
                type="button"
                onClick={() => void fetchLiveRoles()}
                className="btn-secondary text-xs py-1.5 px-3 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700"
              >
                Tải lại
              </button>
            </div>
          ) : (
            <div className="modern-card overflow-hidden">
              <div className="p-3 bg-slate-50/50 border-b border-slate-200 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-700">
                    Mô hình phân quyền hoạt động:
                  </span>
                  <span className="badge-ok text-[11px]">
                    Vai trò đang hoạt động: {liveRoles.length} vai trò (
                    {liveRoles.filter((r) => !r.is_system).length} tùy chỉnh)
                  </span>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold uppercase text-[11px] tracking-wider">
                      <th className="py-3 px-4 w-1/3">Tính Năng & Nghiệp Vụ</th>
                      <th className="py-3 px-4">Quy Tắc Ràng Buộc</th>
                      {liveRoles.map((r) => (
                        <th key={r.id} className="py-3 px-3 text-center whitespace-nowrap">
                          <div className="flex flex-col items-center">
                            <span className="font-bold text-slate-800">{r.name}</span>
                            <span
                              className={`text-[9px] font-medium px-1.5 py-0.2 rounded mt-0.5 ${
                                r.is_system
                                  ? 'bg-slate-100 text-slate-500'
                                  : 'bg-blue-50 text-blue-600 border border-blue-200'
                              }`}
                            >
                              {r.is_system ? 'Mặc định' : 'Tùy chỉnh'}
                            </span>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {permissionsMatrix.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/80 transition">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">
                            {row.name || row.feature}
                          </div>
                          <div className="text-[11px] font-mono text-blue-600 font-normal">
                            {row.code}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-500 font-mono text-[11px]">
                          {row.rule}
                        </td>
                        {liveRoles.map((role) => {
                          const hasPerm = (role.permissions || []).some(
                            (p) => p.code === row.code || p.id === row.id
                          );
                          return (
                            <td key={role.id} className="py-3 px-3 text-center">
                              <span
                                className={`w-6 h-6 mx-auto rounded-md inline-flex items-center justify-center ${
                                  hasPerm
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                    : 'bg-slate-100 text-slate-400 border border-slate-200'
                                }`}
                                title={
                                  hasPerm
                                    ? `Được cấp quyền: ${role.name}`
                                    : `Không có quyền: ${role.name}`
                                }
                              >
                                {hasPerm ? (
                                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                                ) : (
                                  <X className="size-3.5" aria-hidden="true" />
                                )}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 4: REMOTE DEVICE SESSIONS */}
      {activeSubTab === 'devices' && (
        <div className="space-y-4">
          <div className="modern-card p-4 bg-slate-50/70 text-xs space-y-1">
            <h4 className="font-bold text-slate-900 flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-600" />
              <span>Thu hồi quyền thiết bị từ xa</span>
            </h4>
            <p className="text-slate-600 text-[11px]">
              Khi thiết bị PDA của nhân viên kho bị thất lạc, Chủ Shop có thể thu hồi phiên tức thì.
              Máy bị thu hồi khi có mạng sẽ nhận mã <strong>401 device_revoked</strong> và bị hủy
              quyền đồng bộ dữ liệu.
            </p>
          </div>

          <div className="space-y-3">
            {deviceSessions.map((session) => (
              <div
                key={session.id}
                className="modern-card p-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3"
              >
                <div className="flex items-center gap-3.5">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                    <Smartphone className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <strong className="text-slate-900 text-xs">{session.device_name}</strong>
                      {session.is_current && (
                        <span className="badge-ok text-[10px]">Thiết bị này</span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 space-x-2">
                      <span>
                        Người dùng: <strong>{session.user_name}</strong>
                      </span>
                      <span>·</span>
                      <span>
                        Chi nhánh: <strong>{session.store_scope}</strong>
                      </span>
                      <span>·</span>
                      <span className="font-mono">
                        IP: {session.ip_address} ({session.location})
                      </span>
                    </div>
                  </div>
                </div>

                {!session.is_current && (
                  <button
                    type="button"
                    onClick={() => handleRevokeDevice(session.id, session.user_name)}
                    className="btn-danger text-xs py-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Thu Hồi Quyền (Revoke)</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MODAL: EDIT USER PERMISSIONS & SCOPES */}
      {editingUser && (
        <div
          className="fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4 animate-in fade-in"
          data-testid="scope-edit-modal"
        >
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95">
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
                <label className="font-bold text-slate-700 block mb-1">
                  Họ và Tên Nhân Viên <span className="text-rose-500">*</span>:
                </label>
                <input
                  type="text"
                  value={editFullName}
                  onChange={(e) => setEditFullName(e.target.value)}
                  placeholder="Nhập họ và tên..."
                  className="modern-input w-full text-xs font-semibold"
                  data-testid="edit-fullname-input"
                />
                {fieldErrors.full_name && (
                  <p className="text-xs text-rose-600 mt-1" data-testid="field-error-full-name">
                    {fieldErrors.full_name}
                  </p>
                )}
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Vai Trò Phân Quyền:</label>
                <select
                  value={editRole}
                  onChange={(e: any) => setEditRole(e.target.value)}
                  className="modern-input w-full text-xs font-semibold"
                  data-testid="edit-role-select"
                >
                  {EDIT_ROLE_OPTIONS.filter(
                    (opt) =>
                      opt.value !== 'OWNER' ||
                      user?.role === 'OWNER' ||
                      editingUser.role === 'OWNER'
                  ).map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1.5">
                  Phạm Vi Cửa Hàng / Chi Nhánh Được Phép Truy Cập:
                </label>
                <div className="space-y-2 p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-900 pb-1.5 border-b border-slate-200">
                    <input
                      type="checkbox"
                      data-testid="store-scope-wildcard"
                      checked={editStoreScopes.includes('*')}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setEditStoreScopes(['*']);
                        } else {
                          setEditStoreScopes(['store_01']);
                        }
                      }}
                      className="rounded text-blue-600"
                    />
                    <span>Toàn Hệ Thống (Tất Cả Chi Nhánh)</span>
                  </label>

                  {!editStoreScopes.includes('*') && (
                    <div className="space-y-1.5 pt-1">
                      {stores.map((s) => {
                        const isChecked = editStoreScopes.includes(s.id);
                        return (
                          <label
                            key={s.id}
                            className="flex items-center gap-2 text-slate-700 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                let newStores = [...editStoreScopes];
                                if (e.target.checked) {
                                  newStores.push(s.id);
                                } else {
                                  newStores = newStores.filter((id) => id !== s.id);
                                }
                                setEditStoreScopes(newStores);
                              }}
                              className="rounded text-blue-600"
                            />
                            <span>{s.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
                {fieldErrors.store_scopes && (
                  <p className="text-xs text-rose-600 mt-1" data-testid="field-error-store-scopes">
                    {fieldErrors.store_scopes}
                  </p>
                )}
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1.5">
                  Phạm Vi Kho Vận Được Phép Truy Cập:
                </label>
                <div className="space-y-2 p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-900 pb-1.5 border-b border-slate-200">
                    <input
                      type="checkbox"
                      data-testid="warehouse-scope-wildcard"
                      checked={editWarehouseScopes.includes('*')}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setEditWarehouseScopes(['*']);
                        } else {
                          setEditWarehouseScopes(['wh_tanbinh']);
                        }
                      }}
                      className="rounded text-blue-600"
                    />
                    <span>Tất Cả Kho Vận</span>
                  </label>

                  {!editWarehouseScopes.includes('*') && (
                    <div className="space-y-1.5 pt-1">
                      {AVAILABLE_WAREHOUSES.map((w) => {
                        const isChecked = editWarehouseScopes.includes(w.id);
                        return (
                          <label
                            key={w.id}
                            className="flex items-center gap-2 text-slate-700 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                let newWhs = [...editWarehouseScopes];
                                if (e.target.checked) {
                                  newWhs.push(w.id);
                                } else {
                                  newWhs = newWhs.filter((id) => id !== w.id);
                                }
                                setEditWarehouseScopes(newWhs);
                              }}
                              className="rounded text-blue-600"
                            />
                            <span>{w.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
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
                  disabled={mutationLoading || scopeSaveLoading}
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
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95">
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">Tạm Dừng Người Dùng</h3>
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
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95">
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">Kích Hoạt Lại Người Dùng</h3>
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
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95">
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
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

      {/* MODAL: CREATE NEW STORE */}
      {isNewStoreModalOpen && (
        <div className="fixed inset-0 bg-slate-950/60 z-50 flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-2xl text-xs animate-in zoom-in-95">
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
                    Thêm Cửa Hàng / Chi Nhánh Mới
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Mở rộng mạng lưới cửa hàng và kho vận
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsNewStoreModalOpen(false)}
                className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center font-bold text-xs"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleCreateStore} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Mã Chi Nhánh:</label>
                  <input
                    type="text"
                    value={newStoreCode}
                    onChange={(e) => setNewStoreCode(e.target.value)}
                    placeholder="HCM-BT"
                    className="modern-input w-full font-mono uppercase font-bold text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Số Hotline:</label>
                  <input
                    type="tel"
                    value={newStorePhone}
                    onChange={(e) => setNewStorePhone(e.target.value)}
                    className="modern-input w-full font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Tên Cửa Hàng / Kho:</label>
                <input
                  type="text"
                  value={newStoreName}
                  onChange={(e) => setNewStoreName(e.target.value)}
                  placeholder="Chi Nhánh Bình Thạnh - Kho Phụ"
                  className="modern-input w-full text-xs"
                  required
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Địa Chỉ Chi Tiết:</label>
                <input
                  type="text"
                  value={newStoreAddress}
                  onChange={(e) => setNewStoreAddress(e.target.value)}
                  placeholder="345 Bạch Đằng, P.14, Bình Thạnh, HCM"
                  className="modern-input w-full text-xs"
                  required
                />
              </div>

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsNewStoreModalOpen(false)}
                  className="btn-secondary text-xs"
                >
                  Hủy
                </button>
                <button type="submit" className="btn-primary text-xs">
                  Tạo Chi Nhánh
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: INVITE USER */}
      <InviteUserModal
        isOpen={isInviteOpen}
        onClose={() => setIsInviteOpen(false)}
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
