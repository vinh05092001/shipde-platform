import { CanonicalApiException } from '../auth/auth.service';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import { quoteState } from '../quote-normalization/quote-normalizer';
import { sha256Hex } from './quote-evidence';
import {
  buildQuoteSnapshot,
  type QuoteSnapshotDraft,
  type QuoteSnapshotInput,
  type QuoteSnapshotRow,
  type SnapshotRejection,
} from './quote-snapshot';

const VIEW = {
  id: true,
  order_id: true,
  carrier_account_id: true,
  carrier_code: true,
  service_code: true,
  request_body: true,
  request_sha256: true,
  response_body: true,
  response_sha256: true,
  normalized: true,
  total_payable_vnd: true,
  fee_catalog_revision: true,
  adapter_version: true,
  received_at: true,
  expires_at: true,
  expiry_source: true,
  captured_by: true,
  captured_at: true,
  leadtime_received_at: true,
} as const;

export interface QuoteSnapshotView {
  readonly id: string;
  readonly order_id: string;
  readonly carrier_account_id: string;
  readonly carrier_code: string;
  readonly service_code: string;
  readonly request: { readonly body: string; readonly sha256: string };
  readonly response: { readonly body: string; readonly sha256: string };
  readonly normalized: unknown;
  readonly total_payable_vnd: number;
  readonly fee_catalog_revision: string;
  readonly adapter_version: string;
  readonly received_at: string;
  readonly leadtime_received_at?: string;
  readonly expires_at: string;
  readonly expiry_source: string;
  readonly captured_by: string;
  readonly captured_at: string;
  /** D8: the stored bodies re-hashed on every read; MISMATCH means the evidence is not trusted. */
  readonly integrity: 'VERIFIED' | 'MISMATCH';
}

export type QuoteSnapshotRecord =
  | { readonly ok: true; readonly replayed: boolean; readonly snapshot: QuoteSnapshotView }
  | {
      readonly ok: false;
      readonly reason_code: 'QUOTE_CHANGED';
      readonly field: 'option.total_fee_vnd';
      readonly quote: QuoteSnapshotDraft['normalized'];
    }
  | {
      readonly ok: false;
      readonly reason_code: SnapshotRejection | 'NOT_FOUND' | 'CAPTURE_KEY_CONFLICT';
      readonly field: string;
    };

function knownError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

/** BigInt VND back to number only inside the safe range; anything else is a data fault (500). */
function vnd(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('QUOTE_SNAPSHOT_TOTAL_OUT_OF_RANGE');
  }
  return Number(value);
}

export function toSnapshotView(row: QuoteSnapshotRow): QuoteSnapshotView {
  const verified =
    sha256Hex(row.request_body) === row.request_sha256 &&
    sha256Hex(row.response_body) === row.response_sha256;
  return Object.freeze({
    id: row.id,
    order_id: row.order_id,
    carrier_account_id: row.carrier_account_id,
    carrier_code: row.carrier_code,
    service_code: row.service_code,
    request: Object.freeze({ body: row.request_body, sha256: row.request_sha256 }),
    response: Object.freeze({ body: row.response_body, sha256: row.response_sha256 }),
    normalized: row.normalized,
    total_payable_vnd: vnd(row.total_payable_vnd),
    fee_catalog_revision: row.fee_catalog_revision,
    adapter_version: row.adapter_version,
    ...(row.leadtime_received_at && {
      leadtime_received_at: row.leadtime_received_at.toISOString(),
    }),
    received_at: row.received_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
    expiry_source: row.expiry_source,
    captured_by: row.captured_by,
    captured_at: row.captured_at.toISOString(),
    integrity: verified ? 'VERIFIED' : 'MISMATCH',
  });
}

/**
 * FEAT-QTE-03 A1 persistence. The A2 selection route calls `record` after its own session,
 * permission and order-scope checks. Every query is bound to the caller's merchant, and
 * the composite foreign keys reject an order or carrier account of another shop.
 */
@Injectable()
export class QuoteSnapshotsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async record(
    input: QuoteSnapshotInput & { expectedTotalVnd?: number },
    nowMs = Date.now()
  ): Promise<QuoteSnapshotRecord> {
    const built = buildQuoteSnapshot(input, nowMs);
    if (!built.ok) return built;
    const draft = built.draft;
    const quote = draft.normalized;
    if (
      input.expectedTotalVnd !== undefined &&
      quote.total_payable_vnd !== input.expectedTotalVnd
    ) {
      if (quoteState(quote, nowMs) === 'EXPIRED')
        return { ok: false, reason_code: 'QUOTE_EXPIRED', field: 'option.expires_at' };
      return { ok: false, reason_code: 'QUOTE_CHANGED', field: 'option.total_fee_vnd', quote };
    }
    const held = await this.replay(draft);
    if (held) return held;
    // BR-QTE-03: an expired price cannot become the chosen evidence; the shop refreshes first.
    if (quoteState(draft.normalized, nowMs) === 'EXPIRED') {
      return Object.freeze({ ok: false, reason_code: 'QUOTE_EXPIRED', field: 'option.expires_at' });
    }
    const account = await this.prisma.carrierAccount.findFirst({
      where: { merchant_id: draft.merchant_id, id: draft.carrier_account_id },
      select: { carrier_code: true },
    });
    if (!account)
      return Object.freeze({ ok: false, reason_code: 'NOT_FOUND', field: 'carrier_account_id' });
    try {
      const row = await this.prisma.quoteSnapshot.create({
        data: {
          ...draft,
          draft_input_sha256: input.draft_input_sha256,
          pickup_address: input.pickup_address && { ...input.pickup_address },
          normalized: draft.normalized as unknown as Prisma.InputJsonObject,
          carrier_code: account.carrier_code,
          service_code: draft.normalized.service_code,
          total_payable_vnd: BigInt(draft.normalized.total_payable_vnd),
          fee_catalog_revision: draft.normalized.fee_catalog_revision,
          received_at: new Date(draft.normalized.received_at),
          expires_at: new Date(draft.normalized.expires_at),
          expiry_source: draft.normalized.expiry_source,
        },
        select: VIEW,
      });
      return Object.freeze({ ok: true, replayed: false, snapshot: toSnapshotView(row) });
    } catch (error) {
      // Another capture with this key committed first (unique key): answer from it once.
      if (knownError(error, 'P2002')) {
        const winner = await this.replay(draft);
        if (winner) return winner;
      }
      // The order (or the account, removed meanwhile) is not this shop's.
      if (knownError(error, 'P2003')) {
        return Object.freeze({ ok: false, reason_code: 'NOT_FOUND', field: 'order_id' });
      }
      throw error;
    }
  }

  /** One shop's snapshot by id, or null for a malformed id or another shop's row. */
  async find(merchantId: string, id: string): Promise<QuoteSnapshotView | null> {
    if (!isUuid(merchantId) || !isUuid(id)) return null;
    const row = await this.prisma.quoteSnapshot.findFirst({
      where: { id: id.toLowerCase(), merchant_id: merchantId.toLowerCase() },
      select: VIEW,
    });
    return row ? toSnapshotView(row) : null;
  }

  /** One shop's snapshot by capture key (A2 D13), or null when none is held under it. */
  async findByCaptureKey(
    merchantId: string,
    captureKey: string,
    draftHash?: string
  ): Promise<QuoteSnapshotView | null> {
    if (!isUuid(merchantId)) return null;
    const row = await this.prisma.quoteSnapshot.findUnique({
      where: {
        merchant_id_capture_key: { merchant_id: merchantId.toLowerCase(), capture_key: captureKey },
      },
      select: { ...VIEW, draft_input_sha256: true },
    });
    if (row && (row.draft_input_sha256 ?? undefined) !== draftHash)
      throw new CanonicalApiException(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Khóa chọn giá đã dùng cho lựa chọn khác'
      );
    return row ? toSnapshotView(row) : null;
  }

  /** D9: the same key with the same content replays; the same key with other content conflicts. */
  private async replay(draft: QuoteSnapshotDraft): Promise<QuoteSnapshotRecord | null> {
    const row = await this.prisma.quoteSnapshot.findUnique({
      where: {
        merchant_id_capture_key: { merchant_id: draft.merchant_id, capture_key: draft.capture_key },
      },
      select: { ...VIEW, content_sha256: true },
    });
    if (!row) return null;
    if (row.content_sha256 !== draft.content_sha256) {
      return Object.freeze({
        ok: false,
        reason_code: 'CAPTURE_KEY_CONFLICT',
        field: 'capture_key',
      });
    }
    return Object.freeze({ ok: true, replayed: true, snapshot: toSnapshotView(row) });
  }
}
