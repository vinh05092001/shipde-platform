import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';
import { contractErrors } from './openapi-response';

// FEAT-DASH-02 Slice B harness for carrier-performance.interactions.spec.ts: renders the real
// CarrierPerformancePage inside AuthProvider with GET /api/v1/reports/carrier-performance served
// via page.route and validated against docs/product-spec/contracts/openapi.yaml.
export const ORIGIN = 'http://carrier-performance.test';
export const PATH = '/api/v1/reports/carrier-performance';
export const OPERATION = 'getCarrierPerformance';
export const SERVER_TEXT = 'SERVER-ONLY-SECRET-MESSAGE';
export const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;

export interface Stub {
  status: number;
  json: unknown;
  /** Off-contract on purpose: skips OpenAPI response validation. */
  offContract?: boolean;
}

export interface SeenRequest {
  from: string | null;
  to: string | null;
}

export type Answer = Stub | 'drop' | ((route: Route, seen: SeenRequest) => Promise<void>);

export interface Harness {
  answers: Answer[];
  requests: SeenRequest[];
  problems: string[];
}

export const GHN_ROW = {
  carrier_code: 'GHN',
  shipments: 25,
  outcomes: {
    in_progress: 3,
    delivered: 18,
    returned: 2,
    cancelled: 1,
    lost_or_damaged: 1,
  },
  settled: 21,
  delivery_success_bps: 8571,
  return_bps: 952,
  with_exception: 4,
  exception_bps: 1600,
  cost: {
    charged_shipments: 20,
    charged_fee_total: 620_000,
    average_charged_fee: 31_000,
    quoted_fee_of_charged: 600_000,
    fee_variance_total: 20_000,
  },
};

export const GHTK_ROW = {
  carrier_code: 'GHTK',
  shipments: 10,
  outcomes: {
    in_progress: 0,
    delivered: 9,
    returned: 1,
    cancelled: 0,
    lost_or_damaged: 0,
  },
  settled: 10,
  delivery_success_bps: 9000,
  return_bps: 1000,
  with_exception: 1,
  exception_bps: 1000,
  cost: {
    charged_shipments: 10,
    charged_fee_total: 250_000,
    average_charged_fee: 25_000,
    quoted_fee_of_charged: 270_000,
    fee_variance_total: -20_000,
  },
};

export const UNSETTLED_VP_ROW = {
  carrier_code: 'VIETTEL_POST',
  shipments: 3,
  outcomes: {
    in_progress: 2,
    delivered: 0,
    returned: 0,
    cancelled: 1,
    lost_or_damaged: 0,
  },
  settled: 0,
  delivery_success_bps: null,
  return_bps: null,
  with_exception: 0,
  exception_bps: 0,
  cost: {
    charged_shipments: 0,
    charged_fee_total: 0,
    average_charged_fee: null,
    quoted_fee_of_charged: 0,
    fee_variance_total: 0,
  },
};

export function reportOk(
  carriers: unknown[],
  opts: { from?: string; to?: string; scope?: 'SHOP' | 'GRANTED'; cid?: string } = {}
): Stub {
  return {
    status: 200,
    json: {
      data: {
        from: opts.from ?? '2026-11-06',
        to: opts.to ?? '2026-12-05',
        time_zone: 'Asia/Ho_Chi_Minh',
        scope: opts.scope ?? 'SHOP',
        carriers,
      },
      meta: {
        correlation_id: opts.cid ?? 'corr-ok-1',
        evaluated_at: '2026-12-05T05:30:00.000Z',
      },
    },
  };
}

export function reportFailure(
  status: number,
  code: string,
  extra: Record<string, unknown> = {}
): Stub {
  return {
    status,
    json: {
      error: {
        code,
        message: SERVER_TEXT,
        retryable: status === 503,
        ...extra,
      },
      meta: { correlation_id: `corr-${status}` },
    },
  };
}

export async function buildBundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { CarrierPerformancePage } from './src/features/carrier-performance/CarrierPerformancePage';
        import { AuthProvider } from './src/context/AuthContext';
        window.history.replaceState(null, '', '/reports' + window.location.search);
        createRoot(document.getElementById('root')).render(
          <AuthProvider><CarrierPerformancePage /></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(ORIGIN),
    },
    tsconfig: resolve('tsconfig.json'),
  });
  return bundle.outputFiles[0].text;
}

export async function openPage(
  page: Page,
  script: string,
  h: Harness,
  opts: { signedIn?: boolean; search?: string } = {}
) {
  const signedIn = opts.signedIn ?? true;
  page.on('pageerror', (e) => h.problems.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
      h.problems.push(`console.error: ${msg.text()}`);
    }
  });
  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Hiệu suất hãng vận chuyển</title></head><body><div id="root"></div></body></html>',
      })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname !== PATH || request.method() !== 'GET') {
      h.problems.push(`unexpected request: ${request.method()} ${url.pathname}`);
      return route.fulfill({ status: 404, body: '{}' });
    }
    expect(request.headers().authorization).toBe(`Bearer ${TOKEN}`);
    const seen: SeenRequest = {
      from: url.searchParams.get('from'),
      to: url.searchParams.get('to'),
    };
    h.requests.push(seen);
    const answer = h.answers.length > 1 ? h.answers.shift()! : h.answers[0];
    if (!answer) {
      h.problems.push(`unanswered request: ${url.search}`);
      return route.fulfill({ status: 500, body: '{}' });
    }
    if (answer === 'drop') return route.abort('connectionreset');
    if (typeof answer === 'function') return answer(route, seen);
    if (!answer.offContract) {
      expect(contractErrors(OPERATION, answer.status, answer.json), OPERATION).toEqual([]);
    }
    return route.fulfill({
      status: answer.status,
      contentType: 'application/json',
      body: JSON.stringify(answer.json),
    });
  });

  await page.goto(`${ORIGIN}/${opts.search ?? ''}`);
  if (signedIn) {
    await page.evaluate((token) => {
      localStorage.setItem('shipde_token', token);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'u-1', role: 'OPS_MANAGER', full_name: 'Quản lý vận hành' })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm-1', name: 'Shop mẫu' }));
    }, TOKEN);
  }
  await page.addScriptTag({ content: script });
}
