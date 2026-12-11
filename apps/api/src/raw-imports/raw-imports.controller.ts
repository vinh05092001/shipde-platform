import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { extractClientIp } from '../utils/ip.util';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { RawImportDownloadService } from './raw-import-download.service';
import { assertRawImportId, uploadInput } from './raw-import-input';
import { supersedeInput } from './raw-import-lineage';
import { RawImportLineageService } from './raw-import-lineage.service';
import { readSupersedeBody } from './raw-import-supersede-body';
import { contentDisposition, reprDigest } from './raw-import-integrity';
import { RawImportsExceptionFilter } from './raw-imports-exception.filter';
import { RawImportsService } from './raw-imports.service';
import {
  canWriteSourceType,
  orderFileForbidden,
  readableSourceTypes,
} from './raw-import-source-access';

const IMPORT_PERMISSION = 'reconciliation:import_settlement_bank';
type ShopRequest = Request &
  BankBodyRequest & { correlationId?: string; actorContext?: ActorContext };

function actorOf(req: ShopRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor;
}

/** FEAT-IMP-01 A1-A3: immutable raw statement files. Body parsing: raw-import-body-parser.ts. */
@Controller('api/v1/raw-imports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@RequirePermissions(IMPORT_PERMISSION)
@UseFilters(RawImportsExceptionFilter)
export class RawImportsController {
  constructor(
    @Inject(RawImportsService) private readonly rawImports: RawImportsService,
    @Inject(RawImportDownloadService) private readonly downloads: RawImportDownloadService,
    @Inject(RawImportLineageService) private readonly lineages: RawImportLineageService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** Live permissions: SOURCE_ORDER files also need order permissions (review 09/12 P1-3). */
  private async permissionsOf(actor: ActorContext): Promise<ReadonlySet<string>> {
    return new Set(await this.rbac.getActorPermissions(actor));
  }

  @Post()
  @ThrottleBucket('bulk')
  async upload(
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
    @Req() req: ShopRequest,
    @Res() res: Response
  ) {
    const correlationId = req.correlationId || normalizeCorrelationId();
    const actor = actorOf(req);
    const input = uploadInput(query, body);
    const permissions = await this.permissionsOf(actor);
    if (!canWriteSourceType(permissions, input.sourceType)) {
      throw orderFileForbidden();
    }
    const data = await this.rawImports.upload(input, {
      actor,
      permissions,
      correlationId,
      clientIp: extractClientIp(req),
    });
    return res
      .status(data.duplicate ? 200 : 201)
      .json({ data, meta: { correlation_id: correlationId } });
  }

  @Get()
  async list(@Query() query: Record<string, unknown>, @Req() req: ShopRequest) {
    const actor = actorOf(req);
    const readable = readableSourceTypes(await this.permissionsOf(actor));
    const data = await this.rawImports.list(actor.merchantId, query, readable);
    return { data, meta: { correlation_id: req.correlationId || normalizeCorrelationId() } };
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: ShopRequest) {
    const actor = actorOf(req);
    const readable = readableSourceTypes(await this.permissionsOf(actor));
    const data = await this.rawImports.get(actor.merchantId, id, readable);
    return { data, meta: { correlation_id: req.correlationId || normalizeCorrelationId() } };
  }

  /** A3 D15: replace file `id` with an uploaded corrected file; the body is read after 401/403. */
  @Post(':id/supersede')
  @ThrottleBucket('bulk')
  async supersede(@Param('id') id: string, @Req() req: ShopRequest, @Res() res: Response) {
    const correlationId = req.correlationId || normalizeCorrelationId();
    const actor = actorOf(req);
    assertRawImportId(id);
    const replacementId = supersedeInput(await readSupersedeBody(req));
    const data = await this.lineages.supersede(id, replacementId, {
      actor,
      permissions: await this.permissionsOf(actor),
      correlationId,
      clientIp: extractClientIp(req),
    });
    return res
      .status(data.replayed ? 200 : 201)
      .json({ data, meta: { correlation_id: correlationId } });
  }

  /** A3 D16: the file's revision and its whole lineage. */
  @Get(':id/lineage')
  async lineage(@Param('id') id: string, @Req() req: ShopRequest) {
    const actor = actorOf(req);
    const readable = readableSourceTypes(await this.permissionsOf(actor));
    const data = await this.lineages.lineage(actor.merchantId, id, readable);
    return { data, meta: { correlation_id: req.correlationId || normalizeCorrelationId() } };
  }

  /** A2 D11/D12: the exact stored bytes, only after they re-hash to the recorded checksum. */
  @Get(':id/content')
  async download(@Param('id') id: string, @Req() req: ShopRequest, @Res() res: Response) {
    const correlationId = req.correlationId || normalizeCorrelationId();
    const actor = actorOf(req);
    const { row, bytes } = await this.downloads.download(id, {
      actor,
      correlationId,
      clientIp: extractClientIp(req),
    });
    // res.end, never res.send: Express adds no ETag, so no 304 can replace the evidence.
    res
      .status(200)
      .setHeader('Content-Type', row.content_type)
      .setHeader('Content-Length', String(bytes.length))
      .setHeader('Content-Disposition', contentDisposition(row.file_name))
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .setHeader('Repr-Digest', reprDigest(row.sha256))
      .setHeader('X-Raw-Import-SHA256', row.sha256)
      .end(bytes);
  }
}
