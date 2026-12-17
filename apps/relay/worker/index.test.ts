import { describe, expect, it, vi } from 'vitest';
import app, { generateRoomCode, normalizeRoomCode } from './index.js';
import { InterpreterRoom, translateTextEdge, transcribeAudioEdge } from './room.js';

describe('Relay Worker API', () => {
  it('returns edge health metadata', async () => {
    const res = await app.request('/api/health', {}, { APP_ENV: 'staging' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      app: 'relay',
      env: 'staging',
      runtime: 'cloudflare-workers',
    });
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns public config with supported languages', async () => {
    const res = await app.request(
      '/api/config',
      {},
      { APP_NAME: 'Relay', APP_ENV: 'production', PUBLIC_ORG_NAME: 'Edge Lab' },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; languages: unknown[] };
    expect(body.name).toBe('Relay');
    expect(body.languages.length).toBeGreaterThanOrEqual(10);
  });

  it('mints valid 6-char room codes', async () => {
    const res = await app.request('/api/rooms', { method: 'POST' }, {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; code: string };
    expect(body.ok).toBe(true);
    expect(body.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(normalizeRoomCode(body.code)).toBe(body.code);
    expect(normalizeRoomCode('ab')).toBeNull();
    expect(generateRoomCode()).toHaveLength(6);
  });

  it('rejects invalid room codes on turn submission', async () => {
    const res = await app.request('/api/rooms/x/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(res.status).toBe(400);
  });

  it('transcribes audio and translates text via Workers AI binding', async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ text: 'Where is the train station?' })
      .mockResolvedValueOnce({ response: '駅はどこですか？' });

    const fakeAi = { run } as unknown as Ai;
    const transcript = await transcribeAudioEdge(fakeAi, 'data:audio/webm;base64,AAAA', 'en');
    expect(transcript).toBe('Where is the train station?');

    const translated = await translateTextEdge(fakeAi, transcript, 'en', 'ja');
    expect(translated).toBe('駅はどこですか？');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('routes WebRTC rtc_signal messages only to the targeted peer', () => {
    const sentA: string[] = [];
    const sentB: string[] = [];
    const wsA = {
      deserializeAttachment: () => ({ clientId: 'peerA', name: 'Phone-A', lang: 'en', joinedAt: '' }),
      send: (msg: string) => sentA.push(msg),
    } as unknown as WebSocket;
    const wsB = {
      deserializeAttachment: () => ({ clientId: 'peerB', name: 'Phone-B', lang: 'ja', joinedAt: '' }),
      send: (msg: string) => sentB.push(msg),
    } as unknown as WebSocket;

    const fakeState = {
      getWebSockets: () => [wsA, wsB],
    } as unknown as DurableObjectState;

    const room = new InterpreterRoom(fakeState, {});
    room.webSocketMessage(
      wsA,
      JSON.stringify({
        type: 'rtc_signal',
        to: 'peerB',
        signal: { kind: 'offer', sdp: { type: 'offer', sdp: 'v=0...' } },
      }),
    );

    expect(sentA).toHaveLength(0);
    expect(sentB).toHaveLength(1);
    expect(JSON.parse(sentB[0]!)).toMatchObject({
      type: 'rtc_signal',
      from: 'peerA',
      fromName: 'Phone-A',
      signal: { kind: 'offer' },
    });
  });
});
