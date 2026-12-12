import { Inject, Injectable } from '@nestjs/common';
import type { ChangedCarrierQuote } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import {
  InvalidCarrierQuoteResponseError,
  type QuoteAccount,
} from '../quotes/carrier-quote-client';
import type { ActorContext } from '../rbac/rbac.dto';
import type { QuotePickupSource } from '../quotes/quote-address';
import {
  CAPTURE_TIMEOUT_MS,
  QUOTE_CAPTURE_CLIENT,
  type QuoteCaptureClient,
  type QuoteCaptureOutcome,
} from './quote-capture-client';
import { QuoteSelectionAccess, notFound } from './quote-selection-access';
import type { selectionCommand, QuoteSelection } from './quote-selection-input';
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
    command: ReturnType<typeof selectionCommand>,
    correlationId?: string
  ): Promise<SelectionResult> {
    const grant = await this.access.selection(
      actor,
      orderId,
      command.carrier_account_id,
      'ref' in command ? command.ref : undefined
    );
    const request = 'request' in command ? command.request : grant.draft!.request;
    const input = {
      ...command,
      request: {
        ...request,
        service_codes: [command.service_code],
        account_ids: [command.carrier_account_id],
      },
      draftHash: grant.draft?.hash,
    };
    const order = orderId.toLowerCase();
    const held = await this.held(actor.merchantId, order, input, grant.pii);
    if (held) return held;
    const outcome = await this.ask(grant.account, input, grant.draft?.pickupSource);
    if (outcome.kind !== 'QUOTED') {
      const field = outcome.kind === 'UNSUPPORTED' ? 'service_code' : 'carrier_account_id';
      const message =
        outcome.message ??
        (outcome.reason_code === 'CAPTURE_NOT_IMPLEMENTED'
          ? 'Chưa hỗ trợ lưu báo giá của hãng này.'
          : outcome.kind === 'ACCOUNT_ACTION_REQUIRED'
            ? 'Hãy kiểm tra kết nối tài khoản hãng.'
            : 'Hãng không báo giá dịch vụ này');
      throw new CanonicalApiException(422, 'QUOTE_UNAVAILABLE', message, false, undefined, [
        { field, code: outcome.reason_code, message },
      ]);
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
      draft_input_sha256: input.draftHash,
      pickup_address: outcome.pickup_address,
      leadtime: outcome.leadtime,
      exchange: outcome.exchange,
      option: outcome.option,
      expectedTotalVnd: input.total_fee_vnd,
    });
    if (result.ok)
      return { replayed: result.replayed, snapshot: answer(result.snapshot, grant.pii) };
    switch (result.reason_code) {
      case 'QUOTE_CHANGED': {
        const quote: ChangedCarrierQuote = {
          total_fee_vnd: result.quote.total_payable_vnd,
          service_code: result.quote.service_code,
          fees: result.quote.components.map(({ code, amount_vnd }) => ({ code, amount_vnd })),
          source: grant.account.carrier_code,
          fetched_at: result.quote.received_at,
        };
        throw new CanonicalApiException(
          409,
          'QUOTE_CHANGED',
          'Giá hãng vừa thay đổi',
          true,
          undefined,
          undefined,
          undefined,
          { quote }
        );
      }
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

  /** A stored key replays only for the same order, account, service and confirmed total. */
  private async held(
    merchantId: string,
    order: string,
    input: QuoteSelection & { draftHash?: string },
    pii: boolean
  ) {
    const view = await this.snapshots.findByCaptureKey(
      merchantId,
      input.capture_key,
      input.draftHash
    );
    if (!view) return null;
    const same =
      view.order_id === order &&
      view.carrier_account_id === input.carrier_account_id &&
      view.service_code === input.service_code &&
      view.total_payable_vnd === input.total_fee_vnd;
    if (!same) throw conflict();
    return { replayed: true, snapshot: answer(view, pii) };
  }

  /** D12: one adapter call under the per-account ceiling; the caller never waits past it. */
  private async ask(
    account: QuoteAccount,
    input: QuoteSelection,
    pickupSource?: QuotePickupSource
  ): Promise<QuoteCaptureOutcome> {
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
        this.client.capture(account, input.request, input.service_code, abort.signal, pickupSource),
        ceiling,
      ]);
    } catch (error) {
      if (error instanceof InvalidCarrierQuoteResponseError) throw invalidResponse('option');
      throw unavailable();
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}
