import {
  applySecurityHeaders,
  getPublicConfig,
  signPayloadHmac,
  type BaseWorkerEnv,
} from '@pwa-edge-host/pwa-kit/worker';
import { Hono } from 'hono';

export interface PulseEnv extends BaseWorkerEnv {
  APP_SIGNING_SECRET?: string;
}

interface SignRequestBody {
  id?: unknown;
  text?: unknown;
}

const MAX_NOTE_LENGTH = 2000;
const MAX_ID_LENGTH = 120;

const app = new Hono<{ Bindings: PulseEnv }>();

app.use('/api/*', async (c, next) => {
  await next();
  applySecurityHeaders(c.res.headers);
  c.res.headers.set('Cache-Control', 'no-store');
});

function readEdgeColo(request: Request): string {
  const cf = (request as Request & { cf?: { colo?: string } }).cf;
  return typeof cf?.colo === 'string' && cf.colo.length > 0 ? cf.colo : 'local';
}

app.get('/api/health', (c) => {
  const envName =
    typeof c.env.APP_ENV === 'string' && c.env.APP_ENV.trim().length > 0
      ? c.env.APP_ENV.trim()
      : 'development';

  return c.json({
    ok: true,
    app: 'pulse',
    env: envName,
    timestamp: new Date().toISOString(),
    colo: readEdgeColo(c.req.raw),
    runtime: 'cloudflare-workers',
  });
});

app.get('/api/config', (c) => {
  return c.json(getPublicConfig(c.env, 'pulse'));
});

app.post('/api/sign', async (c) => {
  let body: SignRequestBody;
  try {
    body = (await c.req.json()) as SignRequestBody;
  } catch {
    return c.json(
      {
        ok: false,
        code: 'INVALID_JSON',
        message: 'Request body must be valid JSON.',
      },
      400,
    );
  }

  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const text = typeof body.text === 'string' ? body.text.trim() : '';

  if (id.length === 0 || id.length > MAX_ID_LENGTH) {
    return c.json(
      {
        ok: false,
        code: 'INVALID_ID',
        message: `Field "id" must be 1-${MAX_ID_LENGTH} characters.`,
      },
      400,
    );
  }

  if (text.length === 0 || text.length > MAX_NOTE_LENGTH) {
    return c.json(
      {
        ok: false,
        code: 'INVALID_TEXT',
        message: `Field "text" must be 1-${MAX_NOTE_LENGTH} characters.`,
      },
      400,
    );
  }

  const secret =
    typeof c.env.APP_SIGNING_SECRET === 'string'
      ? c.env.APP_SIGNING_SECRET.trim()
      : '';

  if (secret.length === 0) {
    return c.json(
      {
        ok: false,
        code: 'SECRET_NOT_CONFIGURED',
        message:
          'Set APP_SIGNING_SECRET in GitHub Environment secrets (or .dev.vars locally) and redeploy.',
      },
      503,
    );
  }

  const signedAt = new Date().toISOString();
  const colo = readEdgeColo(c.req.raw);
  const canonicalPayload = `${id}\n${signedAt}\n${text}`;
  const signature = await signPayloadHmac(secret, canonicalPayload);

  return c.json({
    ok: true,
    id,
    signedAt,
    colo,
    verified: true,
    signature,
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
