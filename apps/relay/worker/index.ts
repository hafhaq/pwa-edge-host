import {
  applySecurityHeaders,
  getPublicConfig,
} from '@pwa-edge-host/pwa-kit/worker';
import { Hono } from 'hono';
import { SUPPORTED_LANGUAGES } from './languages.js';
import { InterpreterRoom, type RelayEnv } from './room.js';

export { InterpreterRoom };
export type { RelayEnv };

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeRoomCode(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 4 || cleaned.length > 12) {
    return null;
  }
  return cleaned;
}

export function generateRoomCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) {
    out += ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

function readEdgeColo(request: Request): string {
  const cf = (request as Request & { cf?: { colo?: string } }).cf;
  return typeof cf?.colo === 'string' && cf.colo.length > 0 ? cf.colo : 'local';
}

const app = new Hono<{ Bindings: RelayEnv }>();

app.use('/api/*', async (c, next) => {
  await next();
  if (c.res.status !== 101) {
    applySecurityHeaders(c.res.headers);
    c.res.headers.set('Cache-Control', 'no-store');
  }
});

app.get('/api/health', (c) => {
  const envName =
    typeof c.env.APP_ENV === 'string' && c.env.APP_ENV.trim().length > 0
      ? c.env.APP_ENV.trim()
      : 'development';

  return c.json({
    ok: true,
    app: 'relay',
    env: envName,
    timestamp: new Date().toISOString(),
    colo: readEdgeColo(c.req.raw),
    aiBound: Boolean(c.env.AI),
    roomsBound: Boolean(c.env.ROOMS),
    runtime: 'cloudflare-workers',
  });
});

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

app.get('/api/config', (c) => {
  return c.json({
    ...getPublicConfig(c.env, 'relay'),
    aiBound: Boolean(c.env.AI),
    roomsBound: Boolean(c.env.ROOMS),
    turnConfigured: Boolean(c.env.TURN_TOKEN_ID && c.env.TURN_API_TOKEN),
    languages: SUPPORTED_LANGUAGES,
    iceServers: DEFAULT_ICE_SERVERS,
  });
});

app.get('/api/ice', async (c) => {
  const tokenId = typeof c.env.TURN_TOKEN_ID === 'string' ? c.env.TURN_TOKEN_ID.trim() : '';
  const apiToken = typeof c.env.TURN_API_TOKEN === 'string' ? c.env.TURN_API_TOKEN.trim() : '';

  if (tokenId && apiToken) {
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(tokenId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 86400 }),
        },
      );
      if (res.ok) {
        const data = (await res.json()) as { iceServers?: unknown };
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          return c.json({ ok: true, turn: true, iceServers: data.iceServers });
        }
        if (data.iceServers && typeof data.iceServers === 'object') {
          return c.json({ ok: true, turn: true, iceServers: [data.iceServers] });
        }
      }
    } catch {
      // Fall back to STUN below.
    }
  }

  return c.json({
    ok: true,
    turn: false,
    iceServers: DEFAULT_ICE_SERVERS,
  });
});

app.get('/api/languages', (c) => {
  return c.json({ ok: true, languages: SUPPORTED_LANGUAGES });
});

app.post('/api/rooms', (c) => {
  const code = generateRoomCode();
  return c.json({
    ok: true,
    code,
    colo: readEdgeColo(c.req.raw),
  });
});

app.get('/api/rooms/:code/ws', async (c) => {
  const roomCode = normalizeRoomCode(c.req.param('code'));
  if (!roomCode) {
    return c.json({ ok: false, code: 'INVALID_ROOM', message: 'Invalid room code.' }, 400);
  }
  if (!c.env.ROOMS) {
    return c.json(
      { ok: false, code: 'DO_NOT_BOUND', message: 'Durable Object ROOMS binding is missing.' },
      503,
    );
  }

  const stub = c.env.ROOMS.get(c.env.ROOMS.idFromName(roomCode));
  const incomingUrl = new URL(c.req.url);
  const forwardUrl = new URL('https://room.internal/ws');
  forwardUrl.search = incomingUrl.search;
  forwardUrl.searchParams.set('room', roomCode);

  return stub.fetch(new Request(forwardUrl.toString(), c.req.raw));
});

app.post('/api/rooms/:code/turn', async (c) => {
  const roomCode = normalizeRoomCode(c.req.param('code'));
  if (!roomCode) {
    return c.json({ ok: false, code: 'INVALID_ROOM', message: 'Invalid room code.' }, 400);
  }
  if (!c.env.ROOMS) {
    return c.json(
      { ok: false, code: 'DO_NOT_BOUND', message: 'Durable Object ROOMS binding is missing.' },
      503,
    );
  }

  const stub = c.env.ROOMS.get(c.env.ROOMS.idFromName(roomCode));
  const rawBody = await c.req.text();
  const roomRes = await stub.fetch(
    new Request('https://room.internal/turn', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: rawBody,
    }),
  );
  return new Response(roomRes.body, {
    status: roomRes.status,
    statusText: roomRes.statusText,
    headers: new Headers(roomRes.headers),
  });
});

app.post('/api/rooms/:code/clear', async (c) => {
  const roomCode = normalizeRoomCode(c.req.param('code'));
  if (!roomCode) {
    return c.json({ ok: false, code: 'INVALID_ROOM', message: 'Invalid room code.' }, 400);
  }
  if (!c.env.ROOMS) {
    return c.json(
      { ok: false, code: 'DO_NOT_BOUND', message: 'Durable Object ROOMS binding is missing.' },
      503,
    );
  }

  const stub = c.env.ROOMS.get(c.env.ROOMS.idFromName(roomCode));
  const roomRes = await stub.fetch(new Request('https://room.internal/clear', { method: 'POST' }));
  return new Response(roomRes.body, {
    status: roomRes.status,
    statusText: roomRes.statusText,
    headers: new Headers(roomRes.headers),
  });
});

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api/')) {
    const res = c.json(
      {
        ok: false,
        code: 'NOT_FOUND',
        message: 'API route not found.',
      },
      404,
    );
    applySecurityHeaders(res.headers);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }

  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }

  return c.json({ ok: false, code: 'NOT_FOUND', message: 'Not found.' }, 404);
});

export default app;
