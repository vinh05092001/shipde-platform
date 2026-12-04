import { createHash, randomUUID } from 'node:crypto';
import type { UploadAttachmentDto } from './attachments.dto';
import { AttachmentsService } from './attachments.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUuid } from '../branches/branches.service';

export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jExsAAAAASUVORK5CYII=',
  'base64'
);
export const checksum = createHash('sha256').update(png).digest('hex');
export const UPLOAD_CORRELATION = '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a';
export const body = {
  file_name: 'return_proof.png',
  mime_type: 'image/png',
  entity_type: 'RETURN',
  entity_id: 'ret-12345',
  content_base64: png.toString('base64'),
};
/** The scalar columns of Attachment (prisma/schema.prisma); Prisma rejects any other create key. */
export const ATTACHMENT_COLUMNS = [
  'id',
  'merchant_id',
  'file_name',
  'file_size',
  'mime_type',
  'checksum_sha256',
  'storage_key',
  'storage_bucket',
  'entity_type',
  'entity_id',
  'branch_id',
  'warehouse_id',
  'uploaded_by',
  'status',
  'retention_days',
  'expires_at',
  'metadata',
  'deleted_at',
  'created_at',
  'updated_at',
];
export function fixture() {
  const actor = { merchantId: randomUUID(), userId: randomUUID() } as ActorContext;
  const objects = new Map<string, Buffer>();
  const audits: any[] = [];
  const attachments: any[] = [];
  const intents: any[] = [];
  const createData: any[] = [];
  const storage = {
    putObject: async (key: string, bytes: Buffer) => {
      objects.set(key, bytes);
    },
    deleteObject: async (key: string) => {
      objects.delete(key);
    },
  };
  const prisma = {
    user: {
      findFirst: async () => ({ status: 'active', warehouse_scopes: ['*'], store_scopes: ['*'] }),
    },
    warehouse: {
      // PostgreSQL rejects a non-UUID value in the uuid id predicate (P2023).
      findFirst: async ({ where }: any) => {
        if (where.OR.some((o: any) => 'id' in o && !isUuid(o.id))) throw Error('P2023');
        return { id: 'warehouse', code: 'WH-HN' };
      },
    },
    returnRecord: {
      findFirst: async () => ({
        id: randomUUID(),
        return_warehouse_id: 'warehouse',
        shipment: { branch_id: 'branch' },
      }),
    },
    attachmentOrphanCleanup: {
      create: async ({ data }: any) => {
        const row = { id: randomUUID(), ...data };
        intents.push(row);
        return row;
      },

      updateMany: async ({ where, data }: any) => {
        const row = intents.find(
          (row) =>
            row.id === where.id &&
            row.merchant_id === where.merchant_id &&
            (!where.status || row.status === where.status)
        );
        if (row) Object.assign(row, data);
        return { count: row ? 1 : 0 };
      },
    },
    attachment: {
      create: async ({ data }: any) => {
        const unknown = Object.keys(data).filter((k) => !ATTACHMENT_COLUMNS.includes(k));
        if (unknown.length)
          throw Error(`Unknown argument \`${unknown[0]}\` (PrismaClientValidationError)`);
        createData.push(data);
        const row = { ...data, created_at: new Date(), updated_at: new Date() };
        attachments.push(row);
        return row;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        audits.push(data);
      },
    },
    $queryRaw: async (query: TemplateStringsArray, merchant: string, key?: string) =>
      query.join('').includes('FROM merchants')
        ? [{ id: merchant }]
        : intents.filter((row) => row.merchant_id === merchant && row.idempotency_key === key),
    $executeRaw: async (query: TemplateStringsArray, ...args: string[]) => {
      const [first, second, , fourth] = args;
      const id = args.at(-1);
      const row = intents.find((i) => i.id === id && i.merchant_id === args.at(-2));
      if (!row) return 0;
      if (query.join('').includes('SET idempotency_key'))
        Object.assign(row, { idempotency_key: first, request_hash: second });
      else if (query.join('').includes('SET result')) row.result = JSON.parse(first);
      else if (fourth && ['PENDING', 'ORPHANED'].includes(row.status))
        Object.assign(row, { status: first, error_code: second });
      return 1;
    },
    $transaction: async (fn: any) => fn(prisma),
  };
  const service = new AttachmentsService(
    prisma as never,
    storage as never,
    { S3_BUCKET: 'test', ATTACHMENT_DEFAULT_RETENTION_DAYS: 90 } as never,
    { getActorPermissions: async () => ['shipment:receive_return'] } as never
  );
  const upload = (dto: UploadAttachmentDto = body, key?: string, bytes: Buffer = png) =>
    service.uploadAttachment(actor, dto, bytes, '127.0.0.1', UPLOAD_CORRELATION, key);
  const counts = () => [intents.length, objects.size, attachments.length, audits.length];
  return { upload, counts, objects, storage, audits, intents, prisma, actor, createData };
}
