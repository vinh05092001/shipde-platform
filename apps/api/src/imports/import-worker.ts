import { Prisma } from '@prisma/client';
import { ImportStatus, ImportAuditEvent } from '@shipde/contracts';
import type { ActorContext } from '../rbac/rbac.dto';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { auditImport } from './import-audit';
import { parseCsv } from './imports.parser';
import { TEMPLATE_DEFINITIONS } from './imports.constants';
import {
  normalizeRowsWithTemplate,
  DuplicateHeaderMappingError,
  IMPORT_RULE_VERSIONS,
} from './import-mapping';
import { validateImportRow, type ValidatedRowResult } from './branch-row';
import {
  ImportProcessingError,
  claimImport,
  findStaleImports,
  markImportFailed,
  terminalFailure,
} from './import-recovery';

export class ImportWorker {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService
  ) {}
  start(
    merchantId: string,
    importId: string,
    actor?: ActorContext,
    correlationId?: string,
    clientIp?: string
  ): void {
    void this.run(merchantId, importId, actor, correlationId, clientIp);
  }

  private run(
    merchantId: string,
    importId: string,
    actor?: ActorContext,
    correlationId?: string,
    clientIp?: string
  ) {
    return this.processImport(merchantId, importId, actor, correlationId, clientIp).catch(() => {
      console.error('[ImportsService] Import processing deferred', {
        importId,
        correlationId,
        code: 'PROCESSING_ERROR',
      });
    });
  }
  /** Claims and processes stranded imports one at a time; each claim is conditional. */
  async recoverStale(): Promise<void> {
    for (const imp of await findStaleImports(this.prisma)) {
      await this.run(imp.merchant_id, imp.id);
    }
  }

  public async processImport(
    merchantId: string,
    importId: string,
    actor?: ActorContext,
    correlationId?: string,
    clientIp?: string
  ): Promise<void> {
    const claimedAt = await claimImport(this.prisma, merchantId, importId);
    if (!claimedAt) return;
    const claim = {
      id: importId,
      merchant_id: merchantId,
      status: ImportStatus.VALIDATING,
      updated_at: claimedAt,
    };
    let createdAt: Date | undefined;
    try {
      const imp = await this.prisma.import.findFirst({ where: claim });
      if (!imp) return;
      createdAt = imp.created_at;
      const template = imp.template_type === 'branches' ? TEMPLATE_DEFINITIONS.branches : undefined;
      if (!template) {
        throw new ImportProcessingError(
          'INVALID_TEMPLATE_TYPE',
          'Không xác định được mẫu nhập khẩu cho bản ghi'
        );
      }
      if (!imp.storage_path) {
        throw new ImportProcessingError('STORAGE_ERROR', 'Thiếu địa chỉ lưu trữ của tệp tải lên');
      }

      // Re-read the exact uploaded bytes from durable private storage.
      const rawBuffer = await this.storageService.getObject(imp.storage_path);
      let parsed: ReturnType<typeof parseCsv>;
      try {
        parsed = parseCsv(rawBuffer.toString('utf8'));
      } catch (err: any) {
        if (err instanceof DuplicateHeaderMappingError)
          throw new ImportProcessingError('DUPLICATE_HEADER_MAPPING', err.message);
        throw new ImportProcessingError(
          'FILE_PARSE_ERROR',
          err?.message || 'Không thể đọc dữ liệu tệp tin'
        );
      }

      if (parsed.rows.length === 0) {
        throw new ImportProcessingError('EMPTY_FILE', 'Tệp tải lên không chứa dòng dữ liệu nào');
      }

      // Normalize & validate rows in memory and capture the ACTUAL source-header mapping.
      // Ambiguous header mappings (two columns supplying one template field) are
      // rejected durably as FAILED before any row is staged.
      let normalizedRows: ReturnType<typeof normalizeRowsWithTemplate>['normalizedRows'];
      let headerMapping: ReturnType<typeof normalizeRowsWithTemplate>['headerMapping'];
      try {
        ({ normalizedRows, headerMapping } = normalizeRowsWithTemplate(
          template,
          parsed.headers,
          parsed.rows,
          parsed.rowNumbers
        ));
      } catch (err: any) {
        if (err instanceof DuplicateHeaderMappingError) {
          throw new ImportProcessingError('DUPLICATE_HEADER_MAPPING', err.message);
        }
        throw new ImportProcessingError(
          'FILE_PARSE_ERROR',
          err?.message || 'Không thể chuẩn hóa dữ liệu tệp tin theo mẫu'
        );
      }
      const seenScopeCodes = new Set<string>();
      const validatedRows: ValidatedRowResult[] = [];
      for (const nr of normalizedRows) {
        validatedRows.push(
          validateImportRow(template, nr.rowNumber, nr.rawData, nr.mappedData, seenScopeCodes)
        );
      }

      // BR-BRANCH-03: Single default check across all rows
      const defaultRows = validatedRows.filter((r) => r.normalizedData?.is_default === true);
      if (defaultRows.length > 1) {
        for (const dr of defaultRows) {
          dr.status = 'ERROR';
          dr.issues.push({
            field: 'is_default',
            code: 'MULTIPLE_DEFAULTS',
            message: `Dòng ${dr.rowNumber}: Tệp chứa nhiều dòng được đánh dấu là mặc định. Chỉ được phép có tối đa một mặc định theo BR-BRANCH-03.`,
            severity: 'BLOCKING',
          });
        }
      }

      const totalRows = validatedRows.length;
      const validRows = validatedRows.filter((r) => r.status === 'VALID').length;
      const errorRows = validatedRows.filter((r) => r.status === 'ERROR').length;
      const warningRows = validatedRows.filter((r) => r.status === 'WARNING').length;
      const importStatus = errorRows > 0 ? ImportStatus.BLOCKED : ImportStatus.STAGED;

      // Persist per-row outcomes durably for the imported batch.
      const rowData = validatedRows.map((vr) => ({
        import_id: imp.id,
        row_number: vr.rowNumber,
        raw_data: vr.rawData,
        normalized_data: vr.normalizedData,
        status: vr.status,
        scope_identifier: vr.scopeIdentifier,
        issues_json: vr.issues.length > 0 ? (vr.issues as any) : Prisma.JsonNull,
      }));
      await this.prisma.$transaction(async (tx) => {
        // Merchant lock serializes processing with uploads/promotions of the same tenant.
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;

        // Finalize the durable batch record: counts, actual mapping and status.
        const finalized = await tx.import.updateMany({
          where: claim,
          data: {
            status: importStatus,
            total_rows: totalRows,
            valid_rows: validRows,
            error_rows: errorRows,
            warning_rows: warningRows,
            control_totals: {
              total_rows: totalRows,
              valid_rows: validRows,
              error_rows: errorRows,
              warning_rows: warningRows,
            },
            header_mapping: {
              ...IMPORT_RULE_VERSIONS,
              columns: headerMapping.map((column) => ({ ...column })),
            },
          },
        });
        if (finalized.count === 0) return;
        // Idempotent re-process: replace partial rows left by a crashed earlier run.
        await tx.importRow.deleteMany({
          where: { import_id: imp.id, import: { merchant_id: merchantId } },
        });

        await tx.importRow.createMany({ data: rowData });

        await auditImport(
          tx,
          merchantId,
          actor,
          correlationId,
          clientIp,
          ImportAuditEvent.IMPORT_VALIDATED,
          'import',
          imp.id,
          {
            ...IMPORT_RULE_VERSIONS,
            revision: imp.revision,
            status: importStatus,
            total_rows: totalRows,
            valid_rows: validRows,
            error_rows: errorRows,
            warning_rows: warningRows,
          }
        );
      });
    } catch (err) {
      const terminal = terminalFailure(err, createdAt);
      if (!terminal) throw err; // Transient: the stale sweep re-claims it later.
      await markImportFailed(
        this.prisma,
        merchantId,
        importId,
        claimedAt,
        terminal,
        actor,
        clientIp,
        correlationId
      );
    }
  }
}
