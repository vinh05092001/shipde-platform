import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const read = async (path) =>
  (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const edge = await read('./Caddyfile');

assert.match(await read('../../apps/web/next.config.mjs'), /immutable/);
assert.match(
  await read('../../apps/web/src/context/AuthContext.tsx'),
  /\$\{API_BASE\}\/auth\/login/
);
assert.match(
  await read('../../apps/web/src/app/api/admin/shops/route.ts'),
  /\$\{API_BASE\}\/admin\/shops/
);
assert.match(await read('../../apps/api/src/health/health.controller.ts'), /@Get\('ready'\)/);
assert.match(edge, /bind 127\.0\.0\.1/);
assert.match(edge, /header_up -Forwarded\b/);
assert.match(edge, /header_up -CF-Connecting-IP\b/);
assert.match(edge, /header_up X-Real-IP \{client_ip\}/);
assert.match(edge, /header_up X-Forwarded-For \{client_ip\}/);
assert.match(edge, /client_ip_headers CF-Connecting-IP\n/);
assert.match(edge, /trusted_proxies static \{\$EDGE_TRUSTED_PROXIES:127\.0\.0\.1\/32 ::1\/128\}/);
// #1400 contract: the edge overwrites X-Real-IP with the viewer address and never deletes it.
assert.doesNotMatch(edge, /header_up -X-Real-IP\b/);
assert.match(edge, /header_down Cache-Control "no-store"/);
assert.match(edge, /\/api\/v1\/\* \/auth\/\*/);
assert.match(edge, /rewrite \* \/api\/admin\/shops/);
assert.match(edge, /health_uri \/health\/ready/);
// The response wait must outlast the longest synchronous transaction (120 s + 10 s maxWait).
assert.match(edge, /dial_timeout 3s\n\t\tresponse_header_timeout 150s\n\t\tread_timeout 150s\n/);
assert.match(edge, /keepalive 60s\n/);
assert.equal(edge.match(/import upstream_transport\n/g)?.length, 3);
assert.match(edge, /\t\tabort\n\t\}/);
console.log('PASS: edge contract and source anchors');
if (process.argv[2] === '--contract-only') process.exit(0);

const caddy = Bun.which('caddy');
assert.ok(caddy, 'Put the pinned native Caddy v2.11.9 binary on PATH');
const caddyVersion = Bun.spawnSync([caddy, 'version']);
assert.equal(caddyVersion.exitCode, 0);
assert.match(caddyVersion.stdout.toString().replace(/\r\n/g, '\n'), /^v2\.11\.9(?:\s|$)/);

const local = '127.0.0.1';
const webHost = 'console.test';
const apiHost = 'api.test';
const origin = `http://${webHost}`;
const cache = 'public, max-age=31536000, immutable';
const asset = `/* ${crypto.randomUUID()} ${'synthetic asset '.repeat(90)} */`;
const fixture = await mkdtemp(join(import.meta.dir, '.temp-edge-'));
const responses = { 'Cache-Control': 'public, max-age=60', 'CDN-Cache-Control': 'max-age=60' };
const seen = { api: 0, web: 0 };
let ready = true;
let child;
const servers = [];

function listen(fetch) {
  const server = Bun.serve({ hostname: local, port: 0, fetch });
  servers.push(server);
  return server;
}

function upstream(service) {
  return listen(async (req) => {
    const url = new URL(req.url);
    if (url.pathname === '/health/ready') return new Response(null, { status: ready ? 200 : 503 });
    if (url.pathname === '/health/live') return new Response(null, { status: 200 });
    seen[service]++;
    return Response.json(
      {
        service,
        path: url.pathname + url.search,
        method: req.method,
        body: await req.text(),
        origin: req.headers.get('origin'),
        authorization: req.headers.get('authorization'),
        cookie: req.headers.get('cookie'),
        host: req.headers.get('host'),
        forwarded: req.headers.get('forwarded'),
        forwardedFor: req.headers.get('x-forwarded-for'),
        realIp: req.headers.get('x-real-ip'),
        cfConnectingIp: req.headers.get('cf-connecting-ip'),
      },
      { headers: responses }
    );
  });
}

function send(port, host, path, { method = 'GET', headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: local, port, path, method, headers: { Host: host, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
        );
      }
    );
    req.setTimeout(1500, () => req.destroy(new Error('Loopback request timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

async function eventually(check) {
  const deadline = Date.now() + 8000;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() >= deadline || child?.exitCode != null) throw error;
      await Bun.sleep(100);
    }
  }
}

try {
  await mkdir(join(fixture, 'next-static'));
  await writeFile(join(fixture, 'next-static', 'fixture-a12b34.js'), asset);
  const web = upstream('web');
  const api = upstream('api');
  const reservation = listen(() => new Response(null));
  const edgePort = reservation.port;
  await reservation.stop(true);
  servers.pop();
  const env = {
    ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
    EDGE_PORT: String(edgePort),
    WEB_HOST: webHost,
    API_HOST: apiHost,
    WEB_UPSTREAM: `${local}:${web.port}`,
    API_UPSTREAM: `${local}:${api.port}`,
    STATIC_ROOT: fixture.replaceAll('\\', '/'),
    XDG_CONFIG_HOME: fixture,
    XDG_DATA_HOME: fixture,
  };
  const config = ['--config', join(import.meta.dir, 'Caddyfile'), '--adapter', 'caddyfile'];
  const validate = Bun.spawnSync([caddy, 'validate', ...config], { env, stderr: 'inherit' });
  assert.equal(validate.exitCode, 0, 'Native Caddy validation failed');
  child = Bun.spawn([caddy, 'run', ...config], { env, stdout: 'inherit', stderr: 'inherit' });
  const through = (host, path, options) => send(edgePort, host, path, options);
  const staticPath = '/_next/static/fixture-a12b34.js';

  await eventually(async () => {
    const result = await through(webHost, staticPath);
    assert.equal(result.status, 200);
    assert.equal(result.body.toString(), asset);
  });
  assert.deepEqual(seen, { api: 0, web: 0 });
  const compressed = await through(webHost, staticPath, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(compressed.headers['content-encoding'], 'gzip');
  assert.equal(compressed.headers['cache-control'], cache);
  assert.equal(gunzipSync(compressed.body).toString(), asset);
  const head = await through(webHost, staticPath, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['cache-control'], cache);
  assert.equal(head.body.length, 0);
  assert.ok(head.headers.etag);
  const conditional = await through(webHost, staticPath, {
    headers: { 'If-None-Match': head.headers.etag },
  });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.headers['cache-control'], cache);

  const body = '{"synthetic":true}';
  const headers = {
    Origin: origin,
    Authorization: 'Bearer synthetic',
    Cookie: 'fixture=synthetic',
    Forwarded: 'for=192.0.2.1',
    'X-Forwarded-For': '192.0.2.1',
    'X-Real-IP': '192.0.2.1',
    'Content-Type': 'application/json',
  };
  for (const [host, path, service] of [
    [apiHost, '/api/v1/example?x=1', 'api'],
    [apiHost, '/auth/login', 'api'],
    [webHost, '/api/admin/shops?x=1', 'web'],
    [webHost, '/settings/shop', 'web'],
  ]) {
    const result = await through(host, path, { method: 'POST', headers, body });
    assert.equal(result.status, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal(result.headers['cdn-cache-control'], undefined);
    assert.deepEqual(JSON.parse(result.body), {
      service,
      path,
      method: 'POST',
      body,
      origin,
      authorization: headers.Authorization,
      cookie: headers.Cookie,
      host,
      forwarded: null,
      forwardedFor: local,
      realIp: local,
      cfConnectingIp: null,
    });
  }
  // The trusted loopback ingress supplies the CDN client address; Caddy overwrites one value.
  const viaCdn = await through(apiHost, '/auth/login', {
    method: 'POST',
    headers: { ...headers, 'CF-Connecting-IP': '198.51.100.23' },
    body,
  });
  assert.equal(viaCdn.status, 200);
  const cdnEcho = JSON.parse(viaCdn.body);
  assert.equal(cdnEcho.realIp, '198.51.100.23');
  assert.equal(cdnEcho.forwardedFor, '198.51.100.23');
  assert.equal(cdnEcho.cfConnectingIp, null);
  const beforeDenials = { ...seen };
  for (const [host, path] of [
    [webHost, '/api/orders'],
    [webHost, '/api/admin/shops/other'],
    [webHost, '/health/live'],
    [webHost, '/_next/static/missing.js'],
    [apiHost, '/health/ready'],
    [apiHost, '/admin/shops'],
    [apiHost, staticPath],
  ]) {
    const result = await through(host, path);
    assert.equal(result.status, 404);
    assert.equal(result.headers['cache-control'], 'no-store');
  }
  // An unknown Host gets no response at all: the connection is closed.
  await assert.rejects(through('unknown.test', '/api/v1/example'));
  assert.deepEqual(seen, beforeDenials);

  ready = false;
  await eventually(async () =>
    assert.equal((await through(apiHost, '/api/v1/example')).status, 503)
  );
  const beforeUnavailable = seen.api;
  const unavailable = await through(apiHost, '/api/v1/example');
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers['cache-control'], 'no-store');
  assert.equal(seen.api, beforeUnavailable);
  assert.equal((await send(api.port, apiHost, '/health/live')).status, 200);
  ready = true;
  await eventually(async () =>
    assert.equal((await through(apiHost, '/api/v1/example')).status, 200)
  );
  console.log(
    'PASS: native Caddy loopback routes, cache, upstream isolation, single X-Real-IP overwrite, and readiness recovery'
  );
} finally {
  if (child) {
    child.kill();
    await child.exited;
  }
  await Promise.all(servers.map((server) => server.stop(true)));
  await rm(fixture, { recursive: true });
}
