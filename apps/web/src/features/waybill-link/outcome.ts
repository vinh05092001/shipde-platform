import { LinkError, type LinkFailure, type LinkInput, type WaybillLink } from './api';

export type Phase =
  | { kind: 'editing'; error: LinkError | null }
  | { kind: 'pending'; sent: LinkInput; retry: boolean }
  /** No usable answer: the link may be stored. Frozen; only the exact resend is offered. */
  | { kind: 'unknown'; sent: LinkInput; error: LinkError }
  | { kind: 'linked'; link: WaybillLink; correlationId: string | null }
  /** No form any more; `unsure` when an earlier send's outcome is still unknown. */
  | { kind: 'ended'; error: LinkError; unsure: boolean };

/**
 * The API answers these only after its replay check (a stored identical link is 200), so on a
 * resend they also prove the earlier send stored nothing (waybill-link.service.ts, D9).
 */
const AFTER_REPLAY: readonly LinkFailure[] = [
  'version_conflict',
  'waybill_taken',
  'already_linked',
  'not_editable',
];
const FINAL: readonly LinkFailure[] = ['forbidden', 'not_found', 'already_linked', 'not_editable'];

/**
 * What one answer means for the form (D10d, e). A first send's 400/401/403/404 settle (nothing was
 * stored). A resend of an unknown link is answered 400/401/403/404 before the replay check, so the
 * earlier outcome stays unknown: still frozen, or ended with `unsure`.
 */
export function afterAnswer(
  sent: LinkInput,
  retry: boolean,
  answer: { link: WaybillLink; correlationId: string | null } | LinkError
): Phase {
  if (!(answer instanceof LinkError))
    return { kind: 'linked', link: answer.link, correlationId: answer.correlationId };
  const settles = answer.kind !== 'unknown' && (!retry || AFTER_REPLAY.includes(answer.kind));
  if (FINAL.includes(answer.kind)) return { kind: 'ended', error: answer, unsure: !settles };
  if (!settles) return { kind: 'unknown', sent, error: answer };
  return { kind: 'editing', error: answer };
}
