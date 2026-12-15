import { verifyPayloadHmac } from '@pwa-edge-host/pwa-kit/worker';
import { describe, expect, it } from 'vitest';
import app, { type PulseEnv } from './index.ts';

describe('Pulse Worker API', () => {
  it('returns health status with security and no-store headers', async () => {
    const res = await app.request(
      '/api/health',
      {},
      { APP_ENV: 'staging' } satisfies PulseEnv,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      app: 'pulse',
      env: 'staging',
      colo: 'local',
      runtime: 'cloudflare-workers',
    });
    expect(typeof body.timestamp).toBe('string');
  });

  it('returns public config without leaking secrets', async () => {
    const secret = 'very-secret-signing-value';
    const res = await app.request(
      '/api/config',
      {},
      {
        APP_ENV: 'production',
        APP_NAME: 'Pulse',
        PUBLIC_ORG_NAME: 'Edge Mobile Lab',
        APP_SIGNING_SECRET: secret,
      } satisfies PulseEnv,
    );

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toEqual({
      app: 'pulse',
      name: 'Pulse',
      env: 'production',
      org: 'Edge Mobile Lab',
      signingConfigured: true,
    });
  });

  it('returns 503 SECRET_NOT_CONFIGURED when signing without APP_SIGNING_SECRET', async () => {
    const res = await app.request(
      '/api/sign',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'note-1', text: 'Field observation' }),
      },
      {} satisfies PulseEnv,
    );

    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.code).toBe('SECRET_NOT_CONFIGURED');
  });

  it('validates input and returns verifiable HMAC signature when secret is configured', async () => {
    const secret = 'unit-test-secret-key';
    const env: PulseEnv = { APP_SIGNING_SECRET: secret };

    const invalid = await app.request(
      '/api/sign',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'note-1', text: '   ' }),
      },
      env,
    );
    expect(invalid.status).toBe(400);

    const res = await app.request(
      '/api/sign',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'note-42', text: 'Offline capture test' }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      id: string;
      signedAt: string;
      colo: string;
      verified: boolean;
      signature: string;
    };

    expect(body.ok).toBe(true);
    expect(body.id).toBe('note-42');
    expect(body.verified).toBe(true);

    const canonical = `${body.id}\n${body.signedAt}\nOffline capture test`;
    expect(await verifyPayloadHmac(secret, canonical, body.signature)).toBe(true);
  });

  it('returns JSON 404 for unknown API routes', async () => {
    const res = await app.request('/api/missing', {}, {} satisfies PulseEnv);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      ok: false,
      code: 'NOT_FOUND',
      message: 'API route not found.',
    });
  });
});
