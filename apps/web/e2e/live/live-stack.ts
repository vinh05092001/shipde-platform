import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { connect } from 'node:net';
import * as path from 'node:path';
import type { Page } from '@playwright/test';
import { PrismaClient, type Prisma, type RoleEnum } from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  buildNotificationOutboxKey,
  type NotificationEventType,
} from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '../../../../packages/testkit/src/notifications';

export const WEB = 'http://localhost:3000';
export const API = 'http://localhost:3001';
const WORKER = 'http://localhost:3002';
const APPS = path.resolve(__dirname, '../../..');
const LOGS = path.join(APPS, 'web/test-results/live-logs');
const secret = randomBytes(32).toString('hex');

/**
 * Both stacks write fixtures to a run-marked PostgreSQL database. The notification worker
 * also consumes pending jobs, so the full stack verifies a private Redis before launching it.
 */
function privateServices() {
  const databaseUrl = process.env.LIVE_E2E_DATABASE_URL;
  const redisPort = process.env.LIVE_E2E_REDIS_PORT;
  const runId = process.env.LIVE_E2E_RUN_ID;
  if (!databaseUrl || !runId || !/^[\w-]{16,}$/.test(runId)) {
    throw new Error('[FAIL_CLOSED] Set LIVE_E2E_DATABASE_URL and LIVE_E2E_RUN_ID');
  }
  const db = new URL(databaseUrl);
  if (
    db.hostname !== '127.0.0.1' ||
    ['', '5432', '5433'].includes(db.port) ||
    (redisPort !== undefined && (!/^\d+$/.test(redisPort) || Number(redisPort) === 6379))
  ) {
    throw new Error('[FAIL_CLOSED] The live E2E needs its own local PostgreSQL and Redis');
  }
  return { databaseUrl, redisPort, runId };
}

const services = privateServices();
export const prisma = new PrismaClient({ datasourceUrl: services.databaseUrl });

const env: NodeJS.ProcessEnv = {
  ...process.env,
  PORT: '3001',
  WORKER_HEALTH_PORT: '3002',
  DATABASE_URL: services.databaseUrl,
  REDIS_HOST: '127.0.0.1',
  REDIS_PASSWORD: '',
  AUTH_TOKEN_SECRET: secret,
  AUDIT_IDENTIFIER_HMAC_KEY: randomBytes(32).toString('hex'),
  MFA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  FRONTEND_URL: WEB,
  // Required at startup but not used here. The closed port keeps the shared MinIO out of reach.
  S3_ENDPOINT: 'http://127.0.0.1:9',
  S3_ACCESS_KEY: randomBytes(8).toString('hex'),
  S3_SECRET_KEY: randomBytes(16).toString('hex'),
  CARRIER_MODE: 'disabled',
  NOTIFICATION_EMAIL_PROVIDER_MODE: 'unconfigured',
};

export const OWNER_MARK = (runId: string) => `shipde-live-e2e:${runId}`;

/** Reads one Redis key with a plain RESP command, so the web app needs no Redis client. */
function redisGet(port: number, key: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.setTimeout(5000, () => socket.destroy(new Error('Redis did not answer')));
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      const bulk = /^\$(-?\d+)\r\n/.exec(data);
      if (!bulk) return;
      const size = Number(bulk[1]);
      const start = bulk[0].length;
      if (size < 0) resolve(null);
      else if (data.length >= start + size) resolve(data.slice(start, start + size));
      else return;
      socket.end();
    });
    socket.write(`*2\r\n$3\r\nGET\r\n$${key.length}\r\n${key}\r\n`);
  });
}

async function assertOwnedDatabase() {
  const mark = OWNER_MARK(services.runId);
  const [row] = await prisma.$queryRaw<{ mark: string | null }[]>`
    SELECT shobj_description(oid, 'pg_database') AS mark
    FROM pg_database WHERE datname = current_database()`;
  if (row?.mark !== mark) throw new Error('[FAIL_CLOSED] PostgreSQL is not marked for this run');
}

const answers = (url: string) =>
  fetch(url).then(
    () => true,
    () => false
  );

/** Starts one built app, and fails if something else already uses its port. */
async function start(
  app: string,
  args: string[],
  url: string,
  nodeEnv: 'development' | 'production',
  redisPort = services.redisPort
): Promise<ChildProcess> {
  if (await answers(url)) throw new Error(`[FAIL_CLOSED] ${url} is already in use`);
  fs.mkdirSync(LOGS, { recursive: true });
  const logFile = path.join(LOGS, `${app}.log`);
  const log = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, args, {
    cwd: path.join(APPS, app),
    env: { ...env, NODE_ENV: nodeEnv, REDIS_PORT: redisPort },
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null)
      throw new Error(`${app} exited with code ${child.exitCode}; see ${logFile}`);
    if (await answers(url)) return child;
    await new Promise((done) => setTimeout(done, 500));
  }
  child.kill();
  throw new Error(`${app} did not start; see ${logFile}`);
}

async function stop(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill();
  await exited;
}

let web: ChildProcess | undefined;
let api: ChildProcess | undefined;
let worker: ChildProcess | undefined;

async function startBackend() {
  await assertOwnedDatabase();
  if (
    !services.redisPort ||
    (await redisGet(Number(services.redisPort), 'shipde:live-e2e:owner')) !==
      OWNER_MARK(services.runId)
  ) {
    throw new Error('[FAIL_CLOSED] Redis is not marked for this run');
  }
  api = await start('api', ['dist/main.js'], API, 'development');
  worker = await start('worker', ['dist/main.js'], WORKER, 'development');
}

/** Returns the process IDs before and after, so a test can check that both really changed. */
export async function restartBackend() {
  const before = [api?.pid, worker?.pid];
  await stop(worker);
  await stop(api);
  await startBackend();
  return { before, after: [api?.pid, worker?.pid] };
}

async function startWeb() {
  const next = require.resolve('next/dist/bin/next', { paths: [path.join(APPS, 'web')] });
  web = await start('web', [next, 'start', '-p', '3000'], WEB, 'production');
}

/** Read-only list journeys need the web, API and marked database only. */
export async function startListStack() {
  await assertOwnedDatabase();
  api = await start('api', ['dist/main.js'], API, 'development', '9');
  await startWeb();
}

export async function startStack() {
  await startBackend();
  await startWeb();
}

export async function stopStack() {
  await stop(web);
  await stop(worker);
  await stop(api);
  await prisma.$disconnect();
}

export async function createUser(role: RoleEnum) {
  const id = randomUUID().slice(0, 8);
  const merchant = await prisma.merchant.create({
    data: { name: `Live E2E ${id}`, code: `LIVE${id}`, status: 'ACTIVE' },
  });
  return prisma.user.create({
    data: {
      merchant_id: merchant.id,
      email: `${id}@example.invalid`,
      email_verified_at: new Date(),
      full_name: `Live ${role}`,
      password_hash: 'unused',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: ['*'],
    },
  });
}

export type LiveUser = Awaited<ReturnType<typeof createUser>>;

/**
 * The API's `v1.<claims>.<HMAC>` access token, signed with this run's own secret. Web code must not
 * import API source, and OWNER login needs MFA. The API rejects the token if its format changes.
 */
function accessToken(user: LiveUser) {
  const iat = Math.floor(Date.now() / 1000);
  const claims = {
    sub: user.id,
    sid: randomUUID(),
    mid: user.merchant_id,
    role: user.role,
    st: 'ACTIVE',
    iat,
    exp: iat + 3600,
    jti: randomUUID(),
  };
  const signed = `v1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`;
}

/** The test origins. Any other request means the build or a test is wrong. */
const ALLOWED_ORIGINS = new Set([WEB, API, WEB.replace('localhost', '127.0.0.1')]);
export const unexpectedRequests: string[] = [];

/** Signs in with a new device session, so each browser has its own token. */
export async function signIn(page: Page, user: LiveUser) {
  const token = accessToken(user);
  await prisma.deviceSession.create({
    data: {
      user_id: user.id,
      merchant_id: user.merchant_id,
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      device_id: `live-${randomUUID()}`,
      device_model: 'Playwright',
      user_agent: 'FEAT-COM-09 live E2E',
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3_600_000),
    },
  });
  await page.context().route(
    (url) => !ALLOWED_ORIGINS.has(url.origin),
    (route) => {
      // Fonts and other page assets are blocked quietly. A data request must never leave.
      if (['fetch', 'xhr', 'websocket', 'eventsource'].includes(route.request().resourceType())) {
        unexpectedRequests.push(route.request().url());
      }
      return route.abort();
    }
  );
  const { id, merchant_id, full_name, role } = user;
  await page.addInitScript(
    ([savedToken, savedUser, savedMerchant]) => {
      if (localStorage.getItem('shipde_token')) return;
      localStorage.setItem('shipde_token', savedToken);
      localStorage.setItem('shipde_user', savedUser);
      localStorage.setItem('shipde_merchant', savedMerchant);
    },
    [
      token,
      JSON.stringify({ id, merchant_id, full_name, role }),
      JSON.stringify({ id: merchant_id, name: 'Live E2E' }),
    ]
  );
  return token;
}

/**
 * Puts a fixture event in the outbox, then waits for the running dispatcher and worker to store its
 * notice. The event itself is fixture evidence; everything after the outbox row is real.
 */
export async function deliver(user: LiveUser, event: NotificationEventType) {
  const merchantId = user.merchant_id;
  if (!merchantId) throw new Error('The recipient needs a merchant');
  const sourceId = `live-${randomUUID()}`;
  const row = await prisma.outboxEvent.create({
    data: {
      event_type: NOTIFICATION_EVENT,
      payload: buildFixtureNotificationEnvelope(event, {
        merchantId,
        sourceId,
        affectedUserId: user.id,
        incidentId: sourceId,
      }) as unknown as Prisma.InputJsonValue,
      correlation_id: `corr-${sourceId}`,
      idempotency_key: buildNotificationOutboxKey({
        merchantId,
        eventType: event,
        sourceFingerprint: sourceId,
      }),
      status: 'PENDING',
      scheduled_at: new Date(),
    },
  });
  // The worker sets PUBLISHED last. The notice alone is too early: its email row is added after it.
  let status: string = row.status;
  for (let i = 0; i < 120 && status !== 'PUBLISHED'; i += 1) {
    await new Promise((done) => setTimeout(done, 500));
    ({ status } = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: row.id } }));
  }
  if (status !== 'PUBLISHED') throw new Error(`${event} was not processed (${status})`);
  return prisma.notification.findFirstOrThrow({
    where: { recipient_user_id: user.id, source_id: sourceId },
    include: { deliveries: true },
  });
}
