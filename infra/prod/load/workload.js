import { check, sleep } from 'k6';
import http from 'k6/http';

// The runner supplies ports from listen(0). No URL, DNS name or path input.
function origin(port) {
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error('Invalid fixture port');
  return `http://127.0.0.1:${port}`;
}
const ready = origin(__ENV.READY_PORT);
const edge = origin(__ENV.EDGE_PORT);
if (!/^[a-f0-9-]{36}$/.test(__ENV.FIXTURE_ID) || !['smoke', 'stress'].includes(__ENV.PROFILE)) {
  throw new Error('Start the disposable fixture with run.mjs');
}
const p95 = Number(__ENV.P95_MS);
if (!(p95 > 0 && p95 <= 2000)) throw new Error('Invalid p95 budget');
const stress = __ENV.PROFILE === 'stress';
const vus = stress ? 4 : 1;
const rounds = stress ? 8 : 2;
export const options = {
  scenarios: {
    surface: {
      executor: 'per-vu-iterations',
      vus,
      iterations: rounds,
      maxDuration: '30s',
      gracefulStop: '1s',
    },
  },
  maxRedirects: 0,
  thresholds: {
    iterations: [`count==${vus * rounds}`],
    http_reqs: [`count==${2 + 8 * vus * rounds}`],
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
    http_req_duration: [`p(95)<${p95}`],
  },
};

const expectedOK = http.expectedStatuses(200);
const expectedDenied = http.expectedStatuses(404);
function get(base, host, path, status = 200) {
  return http.get(base + path, {
    redirects: 0,
    timeout: '1s',
    headers: { Host: host },
    responseCallback: status === 404 ? expectedDenied : expectedOK,
  });
}
function healthy(r) {
  if (r.status !== 200) return false;
  try {
    const body = r.json();
    return (
      body.service === 'api' &&
      body.status === 'ok' &&
      ['database', 'redis', 'storage', 'rbac'].every((dep) => body.checks[dep] === 'up')
    );
  } catch {
    return false;
  }
}
const assetPath = '/_next/static/phase4.js';
export function setup() {
  const probe = get(ready, 'api.test', '/health/ready');
  if (probe.headers['X-Phase4-Fixture'] !== __ENV.FIXTURE_ID || !healthy(probe)) {
    throw new Error('Private fixture readiness preflight failed');
  }
  const asset = get(edge, 'console.test', assetPath);
  if (asset.status !== 200 || asset.headers['X-Phase4-Fixture'] !== __ENV.FIXTURE_ID) {
    throw new Error('Edge fixture ownership preflight failed');
  }
}

function privateResponse(r) {
  return (
    r.headers['Cache-Control']?.toLowerCase().trim() === 'no-store' &&
    !['Cdn-Cache-Control', 'Cloudflare-Cdn-Cache-Control', 'Surrogate-Control'].some(
      (key) => key in r.headers
    )
  );
}
export default function () {
  check(get(ready, 'api.test', '/health/ready'), { 'private API dependencies ready': healthy });
  for (const [host, path, body] of [
    ['api.test', '/api/v1/example', 'fixture api'],
    ['console.test', '/settings/shop', 'fixture web'],
    ['console.test', '/api/admin/shops', 'fixture bridge'],
  ]) {
    check(get(edge, host, path), {
      [`${path} reaches expected surface`]: (r) => r.status === 200 && r.body === body,
      [`${path} private cache policy`]: privateResponse,
    });
  }
  check(get(edge, 'console.test', assetPath), {
    'static asset bytes and public release cache': (r) =>
      r.status === 200 &&
      r.body === '/* phase4 fixture asset */' &&
      r.headers['Cache-Control'] === 'public, max-age=31536000, immutable',
  });
  for (const [host, path] of [
    ['api.test', '/health/ready'],
    ['console.test', '/api/v1/example'],
    ['unknown.test', '/api/v1/example'],
  ]) {
    check(get(edge, host, path, 404), {
      [`${host}${path} denied with no-store`]: (r) => r.status === 404 && privateResponse(r),
    });
  }
  sleep(0.25);
}

export function handleSummary(data) {
  const metrics = {};
  for (const name of [
    'http_reqs',
    'iterations',
    'http_req_duration',
    'http_req_failed',
    'checks',
  ]) {
    metrics[name] = data.metrics[name];
  }
  const checks = data.root_group.checks.map(({ name, passes, fails }) => ({ name, passes, fails }));
  return { 'summary.json': JSON.stringify({ vus, roundsPerVU: rounds, metrics, checks }) };
}
