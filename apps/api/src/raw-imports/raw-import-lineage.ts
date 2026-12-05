import { HttpStatus } from '@nestjs/common';
import type { RawImportLineageView, RawImportRevision, RawSourceType } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** D14: revision 1 is the first file of a chain; a chain holds at most this many revisions. */
export const MAX_REVISION = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD = 'replacement_raw_import_id';

/** One append-only supersede link (`raw_source_file_revisions`). */
export type RevisionLink = {
  lineage_id: string;
  raw_source_file_id: string;
  supersedes_raw_source_file_id: string;
  revision: number;
  linked_by_user_id: string;
  created_at: Date;
};
export type LineageFile = { id: string; source_type: string };

function invalid(code: string, message: string, field = FIELD) {
  return new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR',
    message,
    false,
    undefined,
    [{ field, code, message }]
  );
}

function conflict(code: string, message: string, retryable = false) {
  return new CanonicalApiException(HttpStatus.CONFLICT, code, message, retryable);
}

/** D15: the body is exactly `{"replacement_raw_import_id": "<uuid>"}`; returned lower-case. */
export function supersedeInput(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('INVALID_JSON', 'Nội dung yêu cầu phải là một đối tượng JSON', 'body');
  }
  const unknown = Object.keys(body).find((key) => key !== FIELD);
  if (unknown !== undefined) throw invalid('UNKNOWN_FIELD', 'Trường không được hỗ trợ', 'body');
  const value = (body as Record<string, unknown>)[FIELD];
  if (value === undefined) throw invalid('REQUIRED', 'Cần mã tệp thay thế');
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw invalid('INVALID_FORMAT', 'Mã tệp thay thế không hợp lệ');
  }
  return value.toLowerCase();
}

export function sameFile(): CanonicalApiException {
  return invalid('SAME_FILE', 'Tệp không thể thay thế chính nó');
}

export function lineageConflict(): CanonicalApiException {
  return conflict(
    'RAW_IMPORT_LINEAGE_CONFLICT',
    'Chuỗi phiên bản vừa thay đổi, vui lòng thử lại',
    true
  );
}

export type SupersedeDecision =
  | { kind: 'replay' }
  | { kind: 'create'; lineageId: string; revision: number };

/**
 * D15 rules, in order, over the two locked files and every link that names either of them:
 * other source type, exact replay, current already superseded, replacement already in a chain,
 * full chain; otherwise the next revision of the current file's lineage.
 */
export function decideSupersede(
  current: LineageFile,
  replacement: LineageFile,
  links: RevisionLink[]
): SupersedeDecision {
  if (current.source_type !== replacement.source_type) {
    throw conflict('RAW_IMPORT_SOURCE_TYPE_MISMATCH', 'Hai tệp phải cùng loại nguồn');
  }
  const linkOf = (id: string) => links.find((l) => l.raw_source_file_id === id);
  const replacedBy = (id: string) => links.find((l) => l.supersedes_raw_source_file_id === id);
  if (linkOf(replacement.id)?.supersedes_raw_source_file_id === current.id)
    return { kind: 'replay' };
  if (replacedBy(current.id)) {
    throw conflict('RAW_IMPORT_ALREADY_SUPERSEDED', 'Tệp này đã được thay thế bằng một tệp khác');
  }
  if (linkOf(replacement.id) || replacedBy(replacement.id)) {
    throw conflict(
      'RAW_IMPORT_ALREADY_IN_LINEAGE',
      'Tệp thay thế đã thuộc một chuỗi phiên bản khác'
    );
  }
  const currentLink = linkOf(current.id);
  const revision = (currentLink?.revision ?? 1) + 1;
  if (revision > MAX_REVISION) {
    throw conflict('RAW_IMPORT_LINEAGE_FULL', `Một chuỗi có tối đa ${MAX_REVISION} phiên bản`);
  }
  return { kind: 'create', lineageId: currentLink?.lineage_id ?? current.id, revision };
}

/**
 * D16: the whole chain oldest first, from its first file and its links ordered by revision, with
 * the requested file's own revision. Returns null when the file is not in the chain.
 */
export function lineageView(
  requestedId: string,
  root: LineageFile,
  links: RevisionLink[]
): RawImportLineageView | null {
  const revisions: RawImportRevision[] = [
    {
      raw_import_id: root.id,
      revision: 1,
      supersedes_raw_import_id: null,
      superseded_by_raw_import_id: links[0]?.raw_source_file_id ?? null,
      linked_by_user_id: null,
      linked_at: null,
    },
    ...links.map((link, i) => ({
      raw_import_id: link.raw_source_file_id,
      revision: link.revision,
      supersedes_raw_import_id: link.supersedes_raw_source_file_id,
      superseded_by_raw_import_id: links[i + 1]?.raw_source_file_id ?? null,
      linked_by_user_id: link.linked_by_user_id,
      linked_at: link.created_at.toISOString(),
    })),
  ];
  const own = revisions.find((r) => r.raw_import_id === requestedId);
  if (!own) return null;
  const current = revisions[revisions.length - 1];
  return {
    raw_import_id: requestedId,
    revision: own.revision,
    is_current: own === current,
    lineage: {
      lineage_id: root.id,
      source_type: root.source_type as RawSourceType,
      current_raw_import_id: current.raw_import_id,
      revisions,
    },
  };
}
