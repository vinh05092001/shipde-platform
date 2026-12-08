import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { validateConfig } from '@shipde/config';
import { configureTrustedProxies, extractClientIp } from './ip.util';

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
});
