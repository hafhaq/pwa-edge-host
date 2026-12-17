import { describe, expect, it, vi } from 'vitest';
import app, { parseStructuredResult } from './index.js';

const SAMPLE_IMAGE_BASE64 = `data:image/jpeg;base64,${Buffer.from('x'.repeat(128)).toString('base64')}`;

describe('Lens Worker API', () => {
  it('returns edge health with timezone and location context', async () => {
    const res = await app.request('/api/health', {}, { APP_ENV: 'production' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      app: 'lens',
      env: 'production',
      runtime: 'cloudflare-workers',
    });
    expect(typeof body.localTime).toBe('string');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('parses fenced JSON vision responses cleanly', () => {
    const parsed = parseStructuredResult(
      '```json\n{"verdict":"yes","headline":"Free to park until 8 AM","summary":"Meters are off after 6 PM.","details":["No street sweeping tonight"],"warnings":[],"items":[]}\n```',
    );
    expect(parsed.verdict).toBe('yes');
    expect(parsed.headline).toBe('Free to park until 8 AM');
    expect(parsed.details).toEqual(['No street sweeping tonight']);
  });

  it('validates missing image payload on /api/decode', async () => {
    const res = await app.request(
      '/api/decode',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'parking' }),
      },
      {},
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('MISSING_IMAGE');
  });

  it('decodes a parking sign and auto-accepts Meta license if prompted', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('5016: You need to agree to the license first'))
      .mockResolvedValueOnce({ response: 'agreed' })
      .mockResolvedValueOnce({
        response: JSON.stringify({
          verdict: 'no',
          headline: 'Tow-away zone until 7 PM',
          summary: 'No stopping 4 PM–7 PM Mon–Fri.',
          details: ['Active rush hour lane'],
          warnings: ['Immediate towing enforced'],
          items: [],
        }),
      });

    const res = await app.request(
      '/api/decode',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'parking',
          imageBase64: SAMPLE_IMAGE_BASE64,
          clientTimezone: 'America/New_York',
          clientLocalTime: 'Tuesday, Dec 15, 5:15 PM EST',
        }),
      },
      { AI: { run } as unknown as Ai },
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      result: { verdict: string; headline: string };
    };
    expect(body.ok).toBe(true);
    expect(body.result.verdict).toBe('no');
    expect(body.result.headline).toBe('Tow-away zone until 7 PM');
    expect(run).toHaveBeenCalledTimes(3);
  });
});
