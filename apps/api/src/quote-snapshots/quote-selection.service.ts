import { Inject, Injectable } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import type { QuoteAccount } from '../quotes/carrier-quote-client';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  CAPTURE_TIMEOUT_MS,
  QUOTE_CAPTURE_CLIENT,
  type QuoteCaptureClient,
  type QuoteCaptureOutcome,
} from './quote-capture-client';
import { QuoteSelectionAccess, notFound } from './quote-selection-access';
import type { QuoteSelection } from './quote-selection-input';
import { type QuoteSnapshotView, QuoteSnapshotsService } from './quote-snapshots.service';

/** D15: the snapshot as answered; the exact bodies only to a reader holding pii:unmask. */
export type QuoteSnapshotAnswer = Omit<QuoteSnapshotView, 'request' | 'response'> & {
  request: { body: string | null; sha256: string };
  response: { body: string | null; sha256: string };
};

export interface SelectionResult {
  replayed: boolean;
  snapshot: QuoteSnapshotAnswer;
}

export function answer(view: QuoteSnapshotView, pii: boolean): QuoteSnapshotAnswer {
  return {
    ...view,
    request: { body: pii ? view.request.body : null, sha256: view.request.sha256 },
    response: { body: pii ? view.response.body : null, sha256: view.response.sha256 },
  };
}

const fail = (status: number, code: string, message: string, retryable: boolean, field?: string) =>
  new CanonicalApiException(
    status,
    code,
    message,
    retryable,
    undefined,
    field ? [{ field, code, message: 'Kiểm tra trường này' }] : undefined
  );

const unavailable = () =>
  fail(503, 'CARRIER_UNAVAILABLE', 'Hãng vận chuyển chưa trả lời báo giá', true);
const invalidResponse = (field: string) =>
  fail(502, 'CARRIER_RESPONSE_INVALID', 'Báo giá của hãng không hợp lệ', false, field);
const conflict = () =>
  fail(
    409,
    'IDEMPOTENCY_CONFLICT',
    'Khóa chọn giá đã dùng cho lựa chọn khác',
    false,
    'Idempotency-Key'
  );

/** D10–D13: choose one live carrier price for an order and keep it as the immutable snapshot. */
@Injectable()
export class QuoteSelectionService {
  constructor(
    @Inject(QuoteSelectionAccess) private readonly access: QuoteSelectionAccess,
    @Inject(QuoteSnapshotsService) private readonly snapshots: QuoteSnapshotsService,
    @Inject(QUOTE_CAPTURE_CLIENT) private readonly client: QuoteCaptureClient,
    @Inject(CAPTURE_TIMEOUT_MS) private readonly timeoutMs: number
  ) {}

  async select(
    actor: ActorContext,
    orderId: string,
    input: QuoteSelection,
    correlationId?: string
  ): Promise<SelectionResult> {
    const grant = await this.access.selection(actor, orderId, input.carrier_account_id);
    const order = orderId.toLowerCase();
    const held = await this.held(actor.merchantId, order, input, grant.pii);
    if (held) return held;
    const outcome = await this.ask(grant.account, input);
    if (outcome.kind !== 'QUOTED') {
      const field = outcome.kind === 'UNSUPPORTED' ? 'service_code' : 'carrier_account_id';
      throw fail(422, 'QUOTE_UNAVAILABLE', 'Hãng không báo giá dịch vụ này', false, field);
    }
    const chosen = (outcome.option as { service_code?: unknown } | null)?.service_code;
    if (chosen !== input.service_code) throw invalidResponse('option.service_code');
    const result = await this.snapshots.record({
      merchant_id: actor.merchantId,
      actor_user_id: actor.userId,
      order_id: order,
      carrier_account_id: grant.account.id,
      capture_key: input.capture_key,
      correlation_id: correlationId,
      exchange: outcome.exchange,
      option: outcome.option,
    });
    if (result.ok)
      return { replayed: result.replayed, snapshot: answer(result.snapshot, grant.pii) };
    switch (result.reason_code) {
      case 'CAPTURE_KEY_CONFLICT':
        // A concurrent identical request won the key: answer from its row (D13).
        return (
          (await this.held(actor.merchantId, order, input, grant.pii)) ?? Promise.reject(conflict())
        );
      case 'QUOTE_EXPIRED':
        throw fail(
          409,
          'QUOTE_EXPIRED',
          'Giá đã hết hạn, hãy báo giá lại',
          true,
          'option.expires_at'
        );
      case 'NOT_FOUND':
        return notFound(result.field === 'order_id' ? 'id' : result.field);
      default:
        // The adapter's exchange or option failed the A1 checks; only the field path is named.
        throw invalidResponse(result.field);
    }
  }

  /** D14 */
  async read(actor: ActorContext, id: string): Promise<QuoteSnapshotAnswer> {
    const grant = await this.access.read(actor, id);
    const view = grant && (await this.snapshots.find(actor.merchantId, id));
    if (!grant || !view) return notFound('id');
    return answer(view, grant.pii);
  }

  /** D13: a stored snapshot under this key replays only for the same order, account and service. */
  private async held(merchantId: string, order: string, input: QuoteSelection, pii: boolean) {
    const view = await this.snapshots.findByCaptureKey(merchantId, input.capture_key);
    if (!view) return null;
    const same =
      view.order_id === order &&
      view.carrier_account_id === input.carrier_account_id &&
      view.service_code === input.service_code;
    if (!same) throw conflict();
    return { replayed: true, snapshot: answer(view, pii) };
  }

  /** D12: one adapter call under the per-account ceiling; the caller never waits past it. */
  private async ask(account: QuoteAccount, input: QuoteSelection): Promise<QuoteCaptureOutcome> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ceiling = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new Error('CAPTURE_TIMEOUT'));
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([
        this.client.capture(account, input.request, input.service_code, abort.signal),
        ceiling,
      ]);
    } catch {
      throw unavailable();
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}
