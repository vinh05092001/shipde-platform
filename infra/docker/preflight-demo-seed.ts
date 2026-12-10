import { basename } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  SEED_CARRIER_ACCOUNTS,
  SEED_MERCHANT_CODE,
  SEED_MERCHANT_ID,
  SEED_MFA_FACTOR_ID,
  SEED_USERS,
  SEED_VERIFICATION_TOKENS,
} from './seed.js';

export async function findDemoFixtures(prisma: Pick<PrismaClient, '$transaction'>) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      // If a policy would hide rows, fail rather than give a false clean report.
      await tx.$executeRaw`SET LOCAL row_security = off`;

      const shops = await tx.merchant.findMany({
        where: { OR: [{ id: SEED_MERCHANT_ID }, { code: SEED_MERCHANT_CODE }] },
        select: { id: true, code: true },
        orderBy: { id: 'asc' },
      });
      const merchantIds = shops.map(({ id }) => id);
      const fixtureUser: Prisma.UserWhereInput = {
        OR: [
          { id: { in: SEED_USERS.map(({ id }) => id) } },
          { email: { in: SEED_USERS.map(({ email }) => email), mode: 'insensitive' } },
          { email: { endsWith: '@example.invalid', mode: 'insensitive' } },
          { merchant_id: { in: merchantIds } },
        ],
      };
      const users = await tx.user.findMany({
        where: fixtureUser,
        select: { id: true, merchant_id: true },
        orderBy: { id: 'asc' },
      });
      const carrierAccounts = await tx.carrierAccount.findMany({
        where: {
          OR: [
            { id: { in: SEED_CARRIER_ACCOUNTS.map(({ id }) => id) } },
            { merchant_id: { in: merchantIds } },
          ],
        },
        select: { id: true, merchant_id: true },
        orderBy: { id: 'asc' },
      });
      const factors = await tx.mfaFactor.findMany({
        where: { OR: [{ id: SEED_MFA_FACTOR_ID }, { user: fixtureUser }] },
        select: { id: true, user_id: true },
        orderBy: { id: 'asc' },
      });
      const verificationTokens = await tx.verificationToken.findMany({
        where: {
          OR: [
            { id: { in: SEED_VERIFICATION_TOKENS.map(({ id }) => id) } },
            { token: { in: SEED_VERIFICATION_TOKENS.map(({ token }) => token) } },
            { user: fixtureUser },
          ],
        },
        select: { id: true, user_id: true },
        orderBy: { id: 'asc' },
      });
      return { shops, users, carrierAccounts, factors, verificationTokens };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
  );
}

export function fixtureExitCode(report: Awaited<ReturnType<typeof findDemoFixtures>>): 0 | 1 {
  return Object.values(report).some((rows) => rows.length > 0) ? 1 : 0;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('Thiếu DATABASE_URL / DATABASE_URL is required.');
    process.exitCode = 2;
    return;
  }

  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const report = await findDemoFixtures(prisma);
    // Internal release output: identifiers only; never email, hash, token or credential contents.
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = fixtureExitCode(report);
  } finally {
    await prisma.$disconnect();
  }
}

if (basename(process.argv[1] ?? '') === 'preflight-demo-seed.ts') {
  void main().catch(() => {
    console.error('Không thể kiểm tra dữ liệu mẫu / Demo fixture preflight could not complete.');
    process.exitCode = 2;
  });
}
