import type { CreateDraftError } from './create-draft-api';
import { FRESH, type CreateState } from './create-draft-store';

/**
 * What the create part may offer: the author grant (`allowed`), the check still running, its 403
 * (`denied`), an unreadable answer (`unknown`), a replaced session, or the list's own 403.
 */
export type DraftPermission =
  | 'allowed'
  | 'checking'
  | 'denied'
  | 'unknown'
  | 'replaced'
  | 'list-403';

export interface DraftViewInput {
  state: CreateState;
  permission: DraftPermission;
  /** The held command's token and shop are still the stored session (true when none is held). */
  ownerMatch: boolean;
  /** The user opened the sheet and has not closed it. */
  open: boolean;
}

export interface DraftView {
  /** Whether the create part renders at all. */
  visible: boolean;
  /** The action or notice in place of "Tạo bản nháp" outside the sheet. */
  entry: 'none' | 'create' | 'view-held' | 'recheck' | 'replaced' | 'locked';
  /** Correlation id beside the `locked` entry. */
  lockId: string | null;
  /** Shown outside the closed sheet while a held command's outcome is unknown. */
  pending: string | null;
  /** The confirmed new draft, shown outside the closed sheet. */
  created: boolean;
  sheetOpen: boolean;
  /** Fields and "Lưu bản nháp" are enabled only for a new draft the session may create. */
  editable: boolean;
  /** The form shows the held command's frozen values. */
  frozenValues: boolean;
  saving: boolean;
  /** Fixed texts in the form's outcome box, with its correlation id. */
  outcome: { lines: string[]; correlationId: string | null } | null;
  canRetry: boolean;
  canDiscard: boolean;
  /** After "Bỏ qua, soạn bản nháp mới": does the sheet stay open with an empty, editable form? */
  openAfterDiscard: boolean;
}

export const TEXT = {
  forbidden: 'Vai trò của bạn chưa được cấp quyền soạn biểu giá và chính sách hợp đồng.',
  replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác. Tải lại trang để tiếp tục.',
  replacedUncertain:
    'Phiên này đã được thay bằng một lần đăng nhập khác. Bản nháp có thể đã được tạo: tải lại trang rồi xem danh sách trước khi tạo lại.',
  session: 'Phiên đăng nhập không còn hiệu lực.',
  conflict:
    'Một phiên bản khác của hãng và loại khiếu nại này vừa được tạo, nên bản nháp chưa được lưu. Danh sách đã được tải lại; bấm Lưu bản nháp để tạo phiên bản tiếp theo.',
  rejected:
    'Máy chủ không nhận bản nháp này và chưa lưu gì. Kiểm tra các trường được đánh dấu rồi lưu lại.',
  unknownRetry:
    'Chưa xác nhận được kết quả: bản nháp có thể đã được tạo, hãy xem danh sách. Thử lại sẽ gửi đúng nội dung này và có thể tạo thêm một phiên bản nháp.',
  unknownNoRetry:
    'Chưa xác nhận được kết quả: bản nháp có thể đã được tạo, hãy xem danh sách. Không thể gửi lại bản nháp này trong phiên đăng nhập này.',
  notSaved: 'Chưa lưu được bản nháp.',
  pendingRetry:
    'Bản nháp đã gửi chưa xác nhận được kết quả và có thể đã được tạo. Mở bản nháp đang chờ để thử lại hoặc bỏ qua.',
  pendingNoRetry:
    'Bản nháp đã gửi chưa xác nhận được kết quả và có thể đã được tạo. Không thể gửi lại trong phiên đăng nhập này; hãy xem danh sách.',
} as const;

/** Fixed text per settled failure; the server message is never shown (D13, D22). */
function errorText(error: CreateDraftError, uncertain: boolean): string {
  if (error.kind === 'session') return TEXT.session;
  if (error.kind === 'conflict') return TEXT.conflict;
  if (error.kind === 'rejected') return TEXT.rejected;
  return uncertain ? TEXT.unknownRetry : TEXT.notSaved;
}

/**
 * The single source of the create part's UI (D22, review round 6 state audit): every enabled
 * action and visible message derives from the store state, the permission and the owner match.
 */
export function deriveDraftView({
  state,
  permission,
  ownerMatch,
  open,
}: DraftViewInput): DraftView {
  const { command, sending, locked, error } = state;
  const held = command !== null || sending;
  const uncertain = state.uncertain && command !== null;
  const replaced =
    !ownerMatch || locked?.kind === 'replaced' || (permission === 'replaced' && !held);
  const forbidden = !replaced && locked !== null;
  const editable = !held && !replaced && !forbidden && permission === 'allowed';
  const canRetry = uncertain && !sending && !replaced && !forbidden;
  const canDiscard = uncertain && !sending && !replaced;

  let outcome: DraftView['outcome'] = null;
  if (replaced) {
    const id = locked?.correlationId ?? error?.correlationId ?? command?.requestId ?? null;
    outcome = { lines: [uncertain ? TEXT.replacedUncertain : TEXT.replaced], correlationId: id };
  } else if (forbidden) {
    // A later 403 never settles an earlier unknown outcome: both stay visible, with no retry.
    const lines = uncertain ? [TEXT.unknownNoRetry, TEXT.forbidden] : [TEXT.forbidden];
    outcome = { lines, correlationId: locked?.correlationId ?? null };
  } else if (!sending && error) {
    outcome = { lines: [errorText(error, uncertain)], correlationId: error.correlationId };
  }

  const sheetOpen = open && (held || editable || error !== null || replaced);
  let pending: string | null = null;
  if (uncertain && !sheetOpen) {
    if (replaced) pending = TEXT.replacedUncertain;
    else pending = canRetry ? TEXT.pendingRetry : TEXT.pendingNoRetry;
  }

  let entry: DraftView['entry'] = 'none';
  if (held) entry = 'view-held';
  else if (permission === 'checking' || permission === 'denied' || permission === 'list-403')
    entry = 'none';
  else if (replaced) entry = 'replaced';
  else if (forbidden) entry = 'locked';
  else if (permission === 'allowed') entry = 'create';
  else if (permission === 'unknown') entry = 'recheck';

  const created = state.created !== null && !sheetOpen;
  const view: DraftView = {
    visible: entry !== 'none' || pending !== null || created || sheetOpen,
    entry,
    lockId: entry === 'locked' ? (locked?.correlationId ?? null) : null,
    pending,
    created,
    sheetOpen,
    editable,
    frozenValues: command !== null,
    saving: sending && !replaced && !forbidden,
    outcome,
    canRetry,
    canDiscard,
    openAfterDiscard: false,
  };
  if (canDiscard) {
    // What a discard leaves: no command, the lock kept; only the author grant opens a new form.
    const after = { ...FRESH, locked, owner: state.owner };
    const next = deriveDraftView({ state: after, permission, ownerMatch, open });
    view.openAfterDiscard = next.sheetOpen && next.editable;
  }
  return view;
}
