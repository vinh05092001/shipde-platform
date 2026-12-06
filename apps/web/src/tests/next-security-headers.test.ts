import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import nextConfig from '../../next.config.mjs';

type HeaderRule = { source: string; headers: Array<{ key: string; value: string }> };

describe('Next.js production security headers (FEAT-SEC-01 Slice C)', () => {
  it('disables X-Powered-By, enables compression, sets global defensive headers, and sets immutable CDN cache for static bundles', async () => {
    assert.equal(nextConfig.poweredByHeader, false);
    assert.equal(nextConfig.compress, true);
    const rules = (await nextConfig.headers()) as HeaderRule[];
    const globalRule = rules.find((rule) => rule.source === '/:path*');
    assert.ok(globalRule, 'expected global /:path* security header rule');

    const map = new Map(globalRule.headers.map((h) => [h.key, h.value]));
    assert.equal(map.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(map.get('X-Frame-Options'), 'DENY');
    assert.equal(map.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
    assert.equal(map.get('Permissions-Policy'), 'camera=(), microphone=(), geolocation=()');
    assert.equal(map.get('X-DNS-Prefetch-Control'), 'off');

    const staticRule = rules.find((rule) => rule.source === '/_next/static/:path*');
    assert.ok(staticRule, 'expected /_next/static/:path* immutable CDN cache rule');
    const staticMap = new Map(staticRule.headers.map((h) => [h.key, h.value]));
    assert.equal(staticMap.get('Cache-Control'), 'public, max-age=31536000, immutable');

    const inviteRule = rules.find((rule) => rule.source === '/invite/accept');
    assert.ok(inviteRule, 'expected /invite/accept header override');
    const trackingRule = rules.find((rule) => rule.source === '/recipient-tracking/:path*');
    assert.ok(trackingRule, 'expected /recipient-tracking/:path* header override');
  });
});
