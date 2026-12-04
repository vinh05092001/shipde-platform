import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { WaybillProcessingStatus } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { WAYBILL_NORMALIZATION_VERSION, type MatchQuery } from './waybill-match';
import { exactMatchInSnapshot, shipmentView } from './waybill-match.service';
import { decideProcessingStatus } from './waybill-status';

type EvidenceRow = { staged: number; blocked: number };

/** FEAT-MAT-04 A1: the processing status of one waybill of one carrier account of the shop. */
@Injectable()
export class WaybillStatusService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D4: the FEAT-MAT-01 snapshot (actor, scopes, exact rule) and the statement evidence together. */
  status(actor: ActorContext, query: MatchQuery): Promise<WaybillProcessingStatus> {
    return inScopeSnapshot(this.db, async (tx) => {
      const outcome = await exactMatchInSnapshot(tx, this.rbac, actor, query);
      // FEAT-IMP-04 stores statement waybills already normalized (v1), so equality is exact.
      const [evidence] = await tx.$queryRaw<EvidenceRow[]>`
        SELECT count(*) FILTER (WHERE i.status = 'STAGED')::int AS staged,
               count(*) FILTER (WHERE i.status = 'BLOCKED')::int AS blocked
        FROM carrier_statement_import_lines l
        JOIN carrier_statement_imports i
          ON i.id = l.import_id AND i.merchant_id = l.merchant_id
        WHERE l.merchant_id = ${outcome.merchantId}::uuid
          AND i.merchant_id = ${outcome.merchantId}::uuid
          AND i.carrier_account_id = ${outcome.accountId}::uuid
          AND l.waybill = ${query.waybill}`;
      const lines = { staged: evidence?.staged ?? 0, blocked: evidence?.blocked ?? 0 };
      const status = decideProcessingStatus(outcome.status, lines);
      if (!status)
        throw new CanonicalApiException(
          HttpStatus.NOT_FOUND,
          'RESOURCE_NOT_FOUND',
          'Không tìm thấy tài khoản hãng hoặc vận đơn'
        );
      return {
        carrier_account_id: outcome.accountId,
        normalized_waybill: query.waybill,
        normalization_version: WAYBILL_NORMALIZATION_VERSION,
        status,
        match_status: outcome.status,
        shipment: shipmentView(outcome.shipment),
        statement_lines: lines,
      };
    });
  }
}
