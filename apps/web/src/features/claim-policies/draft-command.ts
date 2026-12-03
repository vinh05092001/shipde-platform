import type { ClaimPolicy, ClaimPolicyInput } from '@shipde/contracts';
import {
  CARRIERS,
  CATEGORIES,
  EVIDENCE,
  TRIGGERS,
  clientRequestId,
  isClaimPolicy,
} from './claim-policies-api';

export const SOURCE_MAX = 512;

/** The form as typed. Selects start empty so nothing is chosen for the user. */
export interface DraftValues {
  carrier_code: '' | ClaimPolicy['carrier_code'];
  claim_category: '' | ClaimPolicy['claim_category'];
  trigger_event: '' | ClaimPolicy['trigger_event'];
  deadline_days: string;
  evidence_requirements: ClaimPolicy['evidence_requirements'];
  source_reference: string;
  effective_from: string;
  effective_to: string;
}
export type DraftField = keyof DraftValues;
export type FieldProblems = Partial<Record<DraftField, string>>;

export const EMPTY_DRAFT: DraftValues = {
  carrier_code: '',
  claim_category: '',
  trigger_event: '',
  deadline_days: '',
  evidence_requirements: [],
  source_reference: '',
  effective_from: '',
  effective_to: '',
};

export const FIELD_ORDER = Object.keys(EMPTY_DRAFT) as DraftField[];

/** Fixed text per field; the same text is shown when the API names the field (D22). */
export const FIELD_MESSAGE: Record<DraftField, string> = {
  carrier_code: 'Chọn hãng vận chuyển.',
  claim_category: 'Chọn loại khiếu nại.',
  trigger_event: 'Chọn sự kiện bắt đầu tính hạn.',
  deadline_days: 'Nhập số ngày nguyên từ 1 đến 365.',
  evidence_requirements: 'Chọn ít nhất một bằng chứng bắt buộc.',
  source_reference: `Nhập nguồn chính sách, tối đa ${SOURCE_MAX} ký tự, không chứa ký tự điều khiển.`,
  effective_from: 'Chọn ngày bắt đầu hiệu lực có thật.',
  effective_to: 'Để trống hoặc chọn ngày không trước ngày bắt đầu hiệu lực.',
};

export const isDraftField = (v: unknown): v is DraftField =>
  typeof v === 'string' && (FIELD_ORDER as string[]).includes(v);

/** A real calendar day in `YYYY-MM-DD` form, as the API checks it (2026-02-30 fails). */
function isDate(v: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === v;
}

/** The API's create rules (claim-policy-input.ts), checked before anything is sent. */
export function fieldProblems(v: DraftValues): FieldProblems {
  const bad: FieldProblems = {};
  const flag = (field: DraftField, broken: boolean) => {
    if (broken) bad[field] = FIELD_MESSAGE[field];
  };
  flag('carrier_code', !(CARRIERS as readonly string[]).includes(v.carrier_code));
  flag('claim_category', !(CATEGORIES as readonly string[]).includes(v.claim_category));
  flag('trigger_event', !(TRIGGERS as readonly string[]).includes(v.trigger_event));
  const days = /^\d{1,3}$/.test(v.deadline_days) ? Number(v.deadline_days) : 0;
  flag('deadline_days', days < 1 || days > 365);
  flag('evidence_requirements', v.evidence_requirements.length === 0);
  const source = v.source_reference.trim();
  // Code points, as the API, OpenAPI maxLength and VARCHAR(512) count them.
  flag('source_reference', !source || [...source].length > SOURCE_MAX || /\p{Cc}/u.test(source));
  flag('effective_from', !isDate(v.effective_from));
  flag(
    'effective_to',
    v.effective_to !== '' &&
      (!isDate(v.effective_to) || (isDate(v.effective_from) && v.effective_to < v.effective_from))
  );
  return bad;
}

/** The published `ClaimPolicyInput`, with `effective_to` always sent (null when open-ended). */
type Body = Required<ClaimPolicyInput>;

/**
 * One create request, fixed when the user presses save. A retry after an unknown outcome sends
 * exactly this body; editing is locked until the command settles (D22).
 */
export interface DraftCommand {
  readonly body: Readonly<Body>;
  readonly json: string;
  /** Shown as the lookup code when the API never answered with its own correlation id. */
  readonly requestId: string;
}

/** Null while any field breaks a rule. */
export function createDraftCommand(v: DraftValues): DraftCommand | null {
  if (Object.keys(fieldProblems(v)).length > 0) return null;
  // Evidence is sent in the published checklist order, whatever order it was ticked in.
  const body: Body = Object.freeze({
    carrier_code: v.carrier_code as Body['carrier_code'],
    claim_category: v.claim_category as Body['claim_category'],
    trigger_event: v.trigger_event as Body['trigger_event'],
    deadline_days: Number(v.deadline_days),
    evidence_requirements: EVIDENCE.filter((code) => v.evidence_requirements.includes(code)),
    source_reference: v.source_reference.trim(),
    effective_from: v.effective_from,
    effective_to: v.effective_to === '' ? null : v.effective_to,
  });
  return Object.freeze({ body, json: JSON.stringify(body), requestId: clientRequestId() });
}

/** The form as the held command froze it, so a remounted form shows exactly what a retry sends. */
export function commandValues(command: DraftCommand): DraftValues {
  const { body } = command;
  return {
    ...body,
    deadline_days: String(body.deadline_days),
    evidence_requirements: [...body.evidence_requirements],
    effective_to: body.effective_to ?? '',
  };
}

/** A 201 is used only as a closed `ClaimPolicy` DRAFT that is exactly the version sent. */
export function decodeCreated(data: unknown, command: DraftCommand): ClaimPolicy | null {
  if (!isClaimPolicy(data) || data.status !== 'DRAFT') return null;
  const sent = command.body;
  const same =
    data.carrier_code === sent.carrier_code &&
    data.claim_category === sent.claim_category &&
    data.trigger_event === sent.trigger_event &&
    data.deadline_days === sent.deadline_days &&
    data.source_reference === sent.source_reference &&
    data.effective_from === sent.effective_from &&
    data.effective_to === sent.effective_to &&
    data.evidence_requirements.length === sent.evidence_requirements.length &&
    sent.evidence_requirements.every((code) => data.evidence_requirements.includes(code));
  return same ? data : null;
}
