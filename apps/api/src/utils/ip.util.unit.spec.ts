import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { validateConfig } from '@shipde/config';
import {
  configureTrustedProxies,
  extractClientIp,
  ipRateLimitKey,
  resetClientIpWarnings,
  warnIfTrustedProxiesDefaulted,
} from './ip.util';

function req(peer: string, headers: Record<string, string | string[]> = {}, ip?: string) {
  // `ip` mimics Express `trust proxy` having already believed X-Forwarded-For.
  return { socket: { remoteAddress: peer }, headers, ip: ip ?? peer };
}

afterEach(() => configureTrustedProxies());

describe('extractClientIp (P0-1 real client IP)', () => {
  it('ignores spoofed forwarding headers from an untrusted peer', () => {
    const spoofed = req(
      '203.0.113.9',
      { 'x-forwarded-for': '198.51.100.1', 'x-real-ip': '198.51.100.2', forwarded: 'for=1.1.1.1' },
      '198.51.100.1'
    );
    assert.equal(extractClientIp(spoofed), '203.0.113.9');
  });

  it('reads the single edge header only from a trusted proxy', () => {
    assert.equal(
      extractClientIp(req('127.0.0.1', { 'x-real-ip': '198.51.100.7' })),
      '198.51.100.7'
    );
    assert.equal(
      extractClientIp(req('::ffff:127.0.0.1', { 'x-real-ip': '2001:db8::1' })),
      '2001:db8::1'
    );
  });

  it('never trusts X-Forwarded-For, even from the trusted proxy', () => {
    const viaXff = req('127.0.0.1', { 'x-forwarded-for': '198.51.100.8' }, '198.51.100.8');
    assert.equal(extractClientIp(viaXff), '127.0.0.1');
  });

  it('falls back to the peer when the edge header is malformed or repeated', () => {
    assert.equal(extractClientIp(req('127.0.0.1', { 'x-real-ip': 'evil, 1.2.3.4' })), '127.0.0.1');
    assert.equal(
      extractClientIp(req('127.0.0.1', { 'x-real-ip': ['1.2.3.4', '5.6.7.8'] })),
      '127.0.0.1'
    );
  });

  it('uses the configured proxy ranges instead of the loopback default', () => {
    configureTrustedProxies(['10.0.0.0/8']);
    assert.equal(extractClientIp(req('127.0.0.1', { 'x-real-ip': '198.51.100.7' })), '127.0.0.1');
    assert.equal(extractClientIp(req('10.1.2.3', { 'x-real-ip': '198.51.100.7' })), '198.51.100.7');
    assert.throws(() => configureTrustedProxies(['not-an-ip/8']));
  });

  it('defaults TRUSTED_PROXY_CIDRS to loopback and rejects malformed entries', () => {
    const env = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      S3_ACCESS_KEY: 'k',
      S3_SECRET_KEY: 's',
    } as NodeJS.ProcessEnv;
    assert.deepEqual(validateConfig(env).TRUSTED_PROXY_CIDRS, ['127.0.0.1/32', '::1/128']);
    assert.deepEqual(
      validateConfig({ ...env, TRUSTED_PROXY_CIDRS: '10.0.0.0/8, fd00::/8' }).TRUSTED_PROXY_CIDRS,
      ['10.0.0.0/8', 'fd00::/8']
    );
    assert.throws(() => validateConfig({ ...env, TRUSTED_PROXY_CIDRS: '10.0.0.0/8,evil.example' }));
  });

  it('keys IPv6 by /64 and leaves IPv4 alone (review P2-3)', () => {
    assert.equal(ipRateLimitKey('198.51.100.7'), '198.51.100.7');
    assert.equal(ipRateLimitKey('2001:db8:1:2::1'), '2001:db8:1:2::/64');
    assert.equal(ipRateLimitKey('2001:0db8:0001:0002:ffff:1:2:3'), '2001:db8:1:2::/64');
    assert.equal(ipRateLimitKey('::1'), '0:0:0:0::/64');
    assert.equal(ipRateLimitKey('64:ff9b::192.0.2.1'), '64:ff9b:0:0::/64');
    assert.notEqual(ipRateLimitKey('2001:db8:1:2::1'), ipRateLimitKey('2001:db8:1:3::1'));
  });

  it('warns, at most once a minute, when X-Real-IP comes from an untrusted peer (review P2-4)', () => {
    resetClientIpWarnings();
    const lines: string[] = [];
    const warn = (line: string) => lines.push(line);
    const spoof = req('203.0.113.9', { 'x-real-ip': '198.51.100.2' });
    assert.equal(extractClientIp(spoof, warn), '203.0.113.9');
    extractClientIp(spoof, warn);
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /203\.0\.113\.9|198\.51\.100\.2/, 'no addresses in the log');
    extractClientIp(req('127.0.0.1', { 'x-real-ip': '198.51.100.2' }), warn);
    assert.equal(lines.length, 1, 'the trusted path does not warn');
  });

  it('warns once at startup in production when TRUSTED_PROXY_CIDRS is unset (review P2-4)', () => {
    const lines: string[] = [];
    const warn = (line: string) => lines.push(line);
    assert.equal(warnIfTrustedProxiesDefaulted({ NODE_ENV: 'production' }, warn), true);
    assert.equal(
      warnIfTrustedProxiesDefaulted(
        { NODE_ENV: 'production', TRUSTED_PROXY_CIDRS: '10.0.0.0/8' },
        warn
      ),
      false
    );
    assert.equal(warnIfTrustedProxiesDefaulted({ NODE_ENV: 'development' }, warn), false);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /TRUSTED_PROXY_CIDRS/);
  });
});
