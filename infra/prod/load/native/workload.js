import { check } from 'k6';
import http from 'k6/http';

function port(value) {
  const number = Number(value);
  if (!/^\d{4,5}$/.test(value) || !Number.isInteger(number) || number < 1024 || number > 65535) {
    throw new Error('Invalid coordinator port');
  }
  return number;
}

const edge = `http://127.0.0.1:${port(__ENV.PROOF_PORT)}`;
const profiles = { smoke: [1, 2], stress: [4, 8] };
const profile = profiles[__ENV.PROFILE];
const budget = Number(__ENV.P95_MS);
if (
  !Array.isArray(profile) ||
  !Number.isInteger(budget) ||
  budget < 1 ||
  budget > 2000 ||
  !/^LB-[a-z][a-z0-9]{7,23}$/.test(__ENV.ORDER_CODE) ||
  !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(__ENV.ORDER_ID) ||
  !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(__ENV.PROOF_BEARER)
) {
  throw new Error('Invalid coordinator workload inputs');
}

function upstreams(value) {
  const distinct = new Set(value.split(',').map(port));
  if (distinct.size !== 2 || value.split(',').length !== 2) {
    throw new Error('Expected two distinct replica ports');
  }
  return [...distinct].map((number) => `127.0.0.1:${number}`);
}

const api = upstreams(__ENV.API_PORTS);
const web = upstreams(__ENV.WEB_PORTS);
const [vus, iterations] = profile;
const rounds = vus * iterations;
export const options = {
  scenarios: {
    proof: {
      executor: 'per-vu-iterations',
      vus,
      iterations,
      maxDuration: '30s',
      gracefulStop: '1s',
    },
  },
  maxRedirects: 0,
  thresholds: {
    http_reqs: [`count==${2 * rounds}`],
    iterations: [`count==${rounds}`],
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
    http_req_duration: [`p(95)<${budget}`],
  },
  noConnectionReuse: true,
};

function privateResponse(response, replicas) {
  return (
    response.status === 200 &&
    response.headers['Cache-Control'] === 'no-store' &&
    !('Cdn-Cache-Control' in response.headers) &&
    !('Cloudflare-Cdn-Cache-Control' in response.headers) &&
    !('Surrogate-Control' in response.headers) &&
    replicas.includes(response.headers['X-Proof-Upstream'])
  );
}

function correctOrder(response) {
  try {
    const rows = response.json('data');
    return (
      Array.isArray(rows) &&
      rows.length === 1 &&
      rows[0].id === __ENV.ORDER_ID &&
      rows[0].source_order_code === __ENV.ORDER_CODE
    );
  } catch {
    return false;
  }
}

export default function () {
  const orders = http.get(
    `${edge}/api/v1/orders?page_size=1&source_order_code=${__ENV.ORDER_CODE}`,
    {
      headers: { Host: 'api.test', Authorization: `Bearer ${__ENV.PROOF_BEARER}` },
      redirects: 0,
      timeout: '1s',
    }
  );
  check(orders, {
    'real private order from an owned API': (r) => privateResponse(r, api) && correctOrder(r),
  });

  const page = http.get(`${edge}/forgot-password`, {
    headers: { Host: 'console.test' },
    redirects: 0,
    timeout: '1s',
  });
  check(page, {
    'real private Next page from an owned web replica': (r) =>
      privateResponse(r, web) &&
      typeof r.body === 'string' &&
      r.body.includes('Khôi Phục Mật Khẩu') &&
      r.body.includes('/_next/static/'),
  });
}

export function handleSummary({ metrics }) {
  return {
    'k6-summary.json': JSON.stringify({
      requests: metrics.http_reqs?.values.count ?? 0,
      iterations: metrics.iterations?.values.count ?? 0,
      p95_ms: metrics.http_req_duration?.values['p(95)'] ?? 0,
      requests_per_second: metrics.http_reqs?.values.rate ?? 0,
      http_error_rate: metrics.http_req_failed?.values.rate ?? 1,
      check_pass_rate: metrics.checks?.values.rate ?? 0,
    }),
  };
}
