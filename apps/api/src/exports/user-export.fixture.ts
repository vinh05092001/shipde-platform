import { ExportsService } from './exports.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
export const capabilities = capabilityStore();

const actor = { userId: 'u-1', merchantId: 'shop-a', role: 'OWNER' };
const dto = { resource: 'users', format: 'csv' } as const;
export const alice = {
  id: 'u-1',
  merchant_id: 'shop-a',
  full_name: 'Trần "Bão", Cường',
  email: 'owner@shopde.test',
  phone: '0912345678',
  role: 'OWNER',
  status: 'active',
  created_at: new Date(0),
};
const users = [
  alice,
  { ...alice, id: 'u-2', full_name: 'Dòng một\nDòng hai', role: 'WAREHOUSE', status: 'suspended' },
  { ...alice, id: 'foreign', merchant_id: 'shop-b' },
];

export function fixture(permissions: string[]) {
  const writes = { jobs: 0, files: 0 };
  const jobs: Record<string, any>[] = [];
  const audits: Record<string, any>[] = [];
  const reads = { jobs: 0, files: 0 };
  const inTenant = ({
    where,
  }: {
    where: { merchant_id: string; role?: string; status?: string };
  }) =>
    users.filter(
      (user) =>
        user.merchant_id === where.merchant_id &&
        (!where.role || user.role === where.role) &&
        (!where.status || user.status === where.status)
    );
  const db = {
    productCapability: capabilities,
    user: {
      count: (query: Parameters<typeof inTenant>[0]) => inTenant(query).length,
      findMany: inTenant,
    },
    exportJob: {
      create: ({ data }: any) => {
        writes.jobs++;
        const job = { ...data, created_at: new Date() };
        jobs.push(job);
        return job;
      },
      findFirst: ({ where, select, omit }: any) => {
        reads.jobs++;
        const job = jobs.find(
          (row) => row.merchant_id === where.merchant_id && row.id === where.id
        );
        if (!job) return null;
        const fields = Object.entries(job).filter(([field]) =>
          select ? select[field] : !omit?.[field]
        );
        if (fields.some(([field]) => field === 'file_data')) reads.files++;
        return Object.fromEntries(fields);
      },
      updateMany: ({ where, data }: any) => {
        const job = jobs.find(
          (row) => row.id === where.id && row.merchant_id === where.merchant_id
        );
        if (
          !job ||
          job.status !== where.status ||
          (where.filters && job.filters.__worker_lease.worker_id !== where.filters.equals)
        )
          return { count: 0 };
        if (data.file_data) writes.files++;
        Object.assign(job, data);
        return { count: 1 };
      },
    },
    auditLog: { create: ({ data }: any) => audits.push(data) },
    $executeRaw: (
      _sql: TemplateStringsArray,
      id: string,
      merchant_id: string,
      user_id: string,
      resource: string,
      format: string,
      filters: string,
      rule_version: string,
      expires_at: Date,
      idempotency_key: string,
      request_hash: string
    ) => {
      if (
        jobs.some(
          (row) => row.merchant_id === merchant_id && row.idempotency_key === idempotency_key
        )
      )
        return 0;
      db.exportJob.create({
        data: {
          id,
          merchant_id,
          user_id,
          resource,
          format,
          filters: JSON.parse(filters),
          rule_version,
          expires_at,
          idempotency_key,
          request_hash,
          status: 'pending',
        },
      });
      return 1;
    },
    $queryRaw: (_sql: TemplateStringsArray, merchant: string, key: string) =>
      jobs.filter((row) => row.merchant_id === merchant && row.idempotency_key === key),
    $transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  const rbac = {
    actorHasPermissions: (_: unknown, required: string[]) =>
      required.every((p) => permissions.includes(p)),
  };
  const service = new ExportsService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return {
    create: (key?: string, filters?: Record<string, unknown>, merchantId = actor.merchantId) =>
      service.createExportJob(
        merchantId,
        { ...actor, merchantId },
        { ...dto, filters },
        '127.0.0.1',
        'request',
        key
      ),
    writes,
    reads,
    service,
    actor,
    db,
    jobs,
    inspect: (id: string) => service.getExportJob(actor.merchantId, actor, id, 'inspect'),
    download: (id: string) =>
      service.downloadExport(actor.merchantId, actor, id, '127.0.0.1', 'download'),
    job: () => jobs.at(-1),
    audits,
  };
}
