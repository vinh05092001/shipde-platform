import type { BatchCommand, FailReason, WriteOutcome } from './batch-write-api';
import { FIELD_TEXT, RESENT_EXISTS_TEXT, failText } from './record-labels';

type Kind = BatchCommand['kind'];

/** What the record panel shows for the last command of one period (D12–D15). */
export type RecorderView =
  | { phase: 'idle' }
  | { phase: 'sending'; command: BatchCommand; resent: boolean }
  | { phase: 'unknown'; command: BatchCommand; correlationId: string | null }
  | {
      phase: 'failed';
      kind: Kind;
      text: string;
      fieldText: string | null;
      correlationId: string | null;
      periodClosed: boolean;
    }
  | { phase: 'done'; kind: Kind; correlationId: string | null };

/** Answers after which the list may have moved on, so it is read again. */
const RELOAD_ON: readonly FailReason[] = [
  'not-found',
  'already-reported',
  'period-closed',
  'conflict',
];

/**
 * D13: only an unknown outcome keeps the command (for an unchanged resend); every definite answer
 * drops it. D15: a 401 asks the screen to end the session and shows nothing.
 */
export function settle(
  command: BatchCommand,
  resent: boolean,
  outcome: WriteOutcome
): { view: RecorderView; reload: boolean; session: boolean } {
  const kind = command.kind;
  if (outcome.status === 'session')
    return { view: { phase: 'idle' }, reload: false, session: true };
  if (outcome.status === 'done')
    return {
      view: { phase: 'done', kind, correlationId: outcome.correlationId },
      reload: true,
      session: false,
    };
  if (outcome.status === 'unknown')
    return {
      view: { phase: 'unknown', command, correlationId: outcome.correlationId },
      reload: false,
      session: false,
    };
  const earlierSend = resent && kind === 'register' && outcome.reason === 'batch-exists';
  const view: RecorderView = {
    phase: 'failed',
    kind,
    text: earlierSend ? RESENT_EXISTS_TEXT : failText(outcome.reason, kind),
    fieldText: outcome.field ? (FIELD_TEXT[outcome.field] ?? null) : null,
    correlationId: outcome.correlationId,
    periodClosed: outcome.reason === 'period-closed',
  };
  return { view, reload: earlierSend || RELOAD_ON.includes(outcome.reason), session: false };
}
