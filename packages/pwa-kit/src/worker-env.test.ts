import { describe, expect, it } from 'vitest';
import {
  applySecurityHeaders,
  getPublicConfig,
  signPayloadHmac,
  verifyPayloadHmac,
} from './worker-env.ts';

describe('getPublicConfig', () => {
  it('returns public config without leaking secrets', () => {
    const secret = 'super-secret-hmac-key-never-leak';
    const result = getPublicConfig(
      {
        APP_ENV: 'production',
        APP_NAME: 'Pulse',
        PUBLIC_ORG_NAME: 'Acme Labs',
        APP_SIGNING_SECRET: secret,
        ANOTHER_SECRET: 'top-secret-token',
      },
      'pulse',
    );

    expect(result).toEqual({
      app: 'pulse',
      name: 'Pulse',
      env: 'production',
      org: 'Acme Labs',
      signingConfigured: true,
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('top-secret-token');
  });

  it('falls back to sensible defaults when optional vars are missing', () => {
    const result = getPublicConfig({}, 'pulse');
    expect(result).toEqual({
      app: 'pulse',
      name: 'pulse',
      env: 'development',
      org: 'Independent Edge Studio',
      signingConfigured: false,
    });
  });
});

describe('HMAC signing and verification', () => {
  it('signs and verifies payloads using Web Crypto SHA-256', async () => {
    const secret = 'test-signing-secret-123';
    const payload = 'note-1:hello-edge';

    const signature = await signPayloadHmac(secret, payload);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyPayloadHmac(secret, payload, signature)).toBe(true);
  });

  it('rejects tampered payloads, wrong secrets, and malformed hex', async () => {
    const secret = 'test-signing-secret-123';
    const signature = await signPayloadHmac(secret, 'note-1:hello-edge');

    expect(await verifyPayloadHmac(secret, 'note-1:tampered', signature)).toBe(false);
    expect(await verifyPayloadHmac('wrong-secret', 'note-1:hello-edge', signature)).toBe(false);
    expect(await verifyPayloadHmac(secret, 'note-1:hello-edge', 'not-hex')).toBe(false);
    expect(await verifyPayloadHmac(secret, 'note-1:hello-edge', 'abcd')).toBe(false);
  });
});

describe('applySecurityHeaders', () => {
  it('sets nosniff, referrer-policy, and frame-options headers', () => {
    const headers = applySecurityHeaders(new Headers());
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(headers.get('X-Frame-Options')).toBe('DENY');
  });
});
