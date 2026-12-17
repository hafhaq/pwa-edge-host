import {
  applySecurityHeaders,
  getPublicConfig,
  type BaseWorkerEnv,
} from '@pwa-edge-host/pwa-kit/worker';
import { Hono } from 'hono';

export interface LensEnv extends BaseWorkerEnv {
  AI?: Ai;
}

export type DecodeMode = 'parking' | 'menu' | 'ingredients' | 'general';

export interface DecodedItem {
  name: string;
  note: string;
  flag?: string;
}

export interface DecodeResult {
  verdict: 'yes' | 'no' | 'caution' | 'info';
  headline: string;
  summary: string;
  details: string[];
  warnings: string[];
  items: DecodedItem[];
}

interface DecodeRequestBody {
  imageBase64?: unknown;
  mode?: unknown;
  targetLang?: unknown;
  dietaryFlags?: unknown;
  clientLocalTime?: unknown;
  clientTimezone?: unknown;
}

interface EdgeContext {
  colo: string;
  city: string;
  region: string;
  country: string;
  timezone: string;
  locationLabel: string;
  localTime: string;
}

const VALID_MODES = new Set<DecodeMode>(['parking', 'menu', 'ingredients', 'general']);
const MAX_IMAGE_BASE64_LENGTH = 3_500_000; // ~2.5 MB max

function readEdgeContext(request: Request, clientTimezone?: string, clientLocalTime?: string): EdgeContext {
  const cf = (
    request as Request & {
      cf?: {
        colo?: string;
        city?: string;
        region?: string;
        country?: string;
        timezone?: string;
      };
    }
  ).cf;

  const colo = typeof cf?.colo === 'string' && cf.colo.length > 0 ? cf.colo : 'local';
  const city = typeof cf?.city === 'string' ? cf.city : '';
  const region = typeof cf?.region === 'string' ? cf.region : '';
  const country = typeof cf?.country === 'string' ? cf.country : '';
  const timezone =
    (typeof clientTimezone === 'string' && clientTimezone.trim().length > 0
      ? clientTimezone.trim()
      : undefined) ??
    (typeof cf?.timezone === 'string' && cf.timezone.length > 0 ? cf.timezone : 'UTC');

  const locationParts = [city, region || country].filter(Boolean);
  const locationLabel = locationParts.length > 0 ? locationParts.join(', ') : 'Edge Local';

  let localTime =
    typeof clientLocalTime === 'string' && clientLocalTime.trim().length > 0
      ? clientLocalTime.trim()
      : '';

  if (!localTime) {
    try {
      localTime = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'long',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }).format(new Date());
    } catch {
      localTime = new Date().toUTCString();
    }
  }

  return {
    colo,
    city,
    region,
    country,
    timezone,
    locationLabel,
    localTime,
  };
}

export function decodeBase64ToBytes(raw: string): Uint8Array {
  const cleaned = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const binary = atob(cleaned.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function buildVisionPrompt(
  mode: DecodeMode,
  edge: EdgeContext,
  targetLang: string,
  dietaryFlags: string[],
): string {
  const schemaInstruction = `Respond with ONLY valid JSON matching this exact schema (no markdown fences, no extra text):
{
  "verdict": "yes" | "no" | "caution" | "info",
  "headline": "Short bold 3-8 word answer",
  "summary": "Clear 1-2 sentence explanation for someone standing on the street holding a phone",
  "details": ["Key rule or fact 1", "Key rule or fact 2"],
  "warnings": ["Any critical catch, tow risk, fee, or allergen"],
  "items": [{"name": "Item or rule name", "note": "Translation, price, or detail", "flag": "optional badge"}]
}`;

  if (mode === 'parking') {
    return `You are an expert city parking sign decoder.
Current local time: ${edge.localTime} (${edge.timezone}).
Location: ${edge.locationLabel}.
Read every sign, arrow, day-of-week, time window, street-sweeping rule, permit exception, and tow-away warning in the photo.
Determine whether a standard passenger car (without a special residential permit) can legally park here RIGHT NOW at ${edge.localTime}.
Set verdict to "yes" if legal right now, "no" if illegal/tow-zone right now, "caution" if paid meter, short time limit, or ambiguous arrow/occlusion.
${schemaInstruction}`;
  }

  if (mode === 'menu') {
    return `You are a culinary translator and local food guide.
Translate the visible menu items in this photo into ${targetLang}.
For each dish in "items", put the translated dish name in "name", a brief appetizing description + visible price in "note", and an optional dietary/spice badge in "flag" (e.g. "Spicy", "Vegetarian", "Popular").
Set verdict to "info", headline to the cuisine/menu type, and summary to 1-2 helpful ordering tips.
${schemaInstruction}`;
  }

  if (mode === 'ingredients') {
    const profile =
      dietaryFlags.length > 0 ? dietaryFlags.join(', ') : 'general allergens (nuts, dairy, gluten, soy, shellfish)';
    return `You are a food & product ingredient safety decoder.
The user's dietary restrictions/preferences: ${profile}.
Carefully read the ingredients list and "contains / may contain" warnings in the photo.
Set verdict to "yes" if SAFE for all listed restrictions, "no" if it clearly violates any restriction, or "caution" if "may contain", unclear, or partially cropped.
List any flagged or notable ingredients in "items" with "flag" set to "AVOID", "CAUTION", or "OK".
${schemaInstruction}`;
  }

  return `You are a fast, practical real-world visual decoder for mobile users.
Identify what is in this photo (sign, receipt, medicine label, transit schedule, product, etc.), translate into ${targetLang} if foreign, and explain what the user needs to know right now.
Current local time: ${edge.localTime} in ${edge.locationLabel}.
Set verdict to "info" (or "caution"/"no" if there is a warning).
${schemaInstruction}`;
}

export function parseStructuredResult(rawText: string): DecodeResult {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const jsonStart = unfenced.indexOf('{');
  const jsonEnd = unfenced.lastIndexOf('}');
  const candidate =
    jsonStart >= 0 && jsonEnd > jsonStart ? unfenced.slice(jsonStart, jsonEnd + 1) : unfenced;

  try {
    const parsed = JSON.parse(candidate) as Record<string, unknown>;
    const rawVerdict = typeof parsed.verdict === 'string' ? parsed.verdict.toLowerCase() : 'info';
    const verdict: DecodeResult['verdict'] =
      rawVerdict === 'yes' || rawVerdict === 'no' || rawVerdict === 'caution' || rawVerdict === 'info'
        ? rawVerdict
        : 'info';

    const toStringArray = (val: unknown): string[] =>
      Array.isArray(val)
        ? val
            .map((v) => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean)
            .slice(0, 12)
        : [];

    const items: DecodedItem[] = Array.isArray(parsed.items)
      ? parsed.items
          .map((item) => {
            if (!item || typeof item !== 'object') {
              return null;
            }
            const rec = item as Record<string, unknown>;
            const name = typeof rec.name === 'string' ? rec.name.trim() : '';
            const note = typeof rec.note === 'string' ? rec.note.trim() : '';
            const flag = typeof rec.flag === 'string' ? rec.flag.trim() : undefined;
            if (!name) {
              return null;
            }
            return flag ? { name, note, flag } : { name, note };
          })
          .filter((x): x is DecodedItem => x !== null)
          .slice(0, 20)
      : [];

    return {
      verdict,
      headline:
        typeof parsed.headline === 'string' && parsed.headline.trim().length > 0
          ? parsed.headline.trim()
          : 'Decoded Result',
      summary:
        typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
          ? parsed.summary.trim()
          : trimmed.slice(0, 400),
      details: toStringArray(parsed.details),
      warnings: toStringArray(parsed.warnings),
      items,
    };
  } catch {
    return {
      verdict: 'info',
      headline: 'Visual Analysis',
      summary: trimmed.slice(0, 600) || 'Unable to read text clearly from this image.',
      details: [],
      warnings: [],
      items: [],
    };
  }
}

function extractVisionText(output: unknown): string {
  if (typeof output === 'string') {
    return output;
  }
  if (output && typeof output === 'object') {
    const rec = output as Record<string, unknown>;
    if (typeof rec.response === 'string') {
      return rec.response;
    }
    if (typeof rec.description === 'string') {
      return rec.description;
    }
  }
  return '';
}

async function runEdgeVision(
  ai: Ai,
  imageBytes: Uint8Array,
  prompt: string,
): Promise<{ text: string; model: string }> {
  const imageArray = Array.from(imageBytes);

  try {
    const primary = await ai.run('@cf/meta/llama-3.2-11b-vision-instruct', {
      prompt,
      image: imageArray,
      max_tokens: 900,
      temperature: 0.1,
    });
    return {
      text: extractVisionText(primary),
      model: '@cf/meta/llama-3.2-11b-vision-instruct',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Meta Llama 3.2 Vision requires a one-time license agreement call per Cloudflare account.
    if (/agree|license|5016/i.test(msg)) {
      await ai.run('@cf/meta/llama-3.2-11b-vision-instruct', { prompt: 'agree' });
      const retry = await ai.run('@cf/meta/llama-3.2-11b-vision-instruct', {
        prompt,
        image: imageArray,
        max_tokens: 900,
        temperature: 0.1,
      });
      return {
        text: extractVisionText(retry),
        model: '@cf/meta/llama-3.2-11b-vision-instruct',
      };
    }

    // Fallback to LLaVA if Llama Vision is unavailable.
    const fallback = await ai.run('@cf/llava-hf/llava-1.5-7b-hf', {
      image: imageArray,
      prompt,
      max_tokens: 512,
    });
    return {
      text: extractVisionText(fallback),
      model: '@cf/llava-hf/llava-1.5-7b-hf',
    };
  }
}

const app = new Hono<{ Bindings: LensEnv }>();

app.use('/api/*', async (c, next) => {
  await next();
  applySecurityHeaders(c.res.headers);
  c.res.headers.set('Cache-Control', 'no-store');
});

app.get('/api/health', (c) => {
  const edge = readEdgeContext(c.req.raw);
  const envName =
    typeof c.env.APP_ENV === 'string' && c.env.APP_ENV.trim().length > 0
      ? c.env.APP_ENV.trim()
      : 'development';

  return c.json({
    ok: true,
    app: 'lens',
    env: envName,
    timestamp: new Date().toISOString(),
    colo: edge.colo,
    location: edge.locationLabel,
    timezone: edge.timezone,
    localTime: edge.localTime,
    aiBound: Boolean(c.env.AI),
    runtime: 'cloudflare-workers',
  });
});

app.get('/api/config', (c) => {
  const edge = readEdgeContext(c.req.raw);
  return c.json({
    ...getPublicConfig(c.env, 'lens'),
    aiBound: Boolean(c.env.AI),
    edge,
  });
});

app.post('/api/decode', async (c) => {
  const startedAt = Date.now();
  let body: DecodeRequestBody;
  try {
    body = (await c.req.json()) as DecodeRequestBody;
  } catch {
    return c.json(
      { ok: false, code: 'INVALID_JSON', message: 'Request body must be valid JSON.' },
      400,
    );
  }

  const modeRaw = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'parking';
  const mode: DecodeMode = VALID_MODES.has(modeRaw as DecodeMode)
    ? (modeRaw as DecodeMode)
    : 'parking';

  const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  if (imageBase64.length === 0) {
    return c.json(
      { ok: false, code: 'MISSING_IMAGE', message: 'Provide a captured photo in imageBase64.' },
      400,
    );
  }
  if (imageBase64.length > MAX_IMAGE_BASE64_LENGTH) {
    return c.json(
      {
        ok: false,
        code: 'IMAGE_TOO_LARGE',
        message: 'Image is too large. Please retry with standard camera compression.',
      },
      413,
    );
  }

  let imageBytes: Uint8Array;
  try {
    imageBytes = decodeBase64ToBytes(imageBase64);
  } catch {
    return c.json(
      { ok: false, code: 'INVALID_IMAGE', message: 'Image payload is not valid base64.' },
      400,
    );
  }

  if (imageBytes.byteLength < 64) {
    return c.json(
      { ok: false, code: 'INVALID_IMAGE', message: 'Image payload appears empty or corrupted.' },
      400,
    );
  }

  const targetLang =
    typeof body.targetLang === 'string' && body.targetLang.trim().length > 0
      ? body.targetLang.trim().slice(0, 32)
      : 'English';

  const dietaryFlags = Array.isArray(body.dietaryFlags)
    ? body.dietaryFlags
        .map((v) => (typeof v === 'string' ? v.trim().slice(0, 32) : ''))
        .filter(Boolean)
        .slice(0, 10)
    : [];

  const edge = readEdgeContext(
    c.req.raw,
    typeof body.clientTimezone === 'string' ? body.clientTimezone : undefined,
    typeof body.clientLocalTime === 'string' ? body.clientLocalTime : undefined,
  );

  if (!c.env.AI) {
    return c.json(
      {
        ok: false,
        code: 'AI_NOT_BOUND',
        message: 'Workers AI binding (AI) is not configured on this Worker.',
      },
      503,
    );
  }

  const prompt = buildVisionPrompt(mode, edge, targetLang, dietaryFlags);

  try {
    const { text, model } = await runEdgeVision(c.env.AI, imageBytes, prompt);
    const result = parseStructuredResult(text);

    return c.json({
      ok: true,
      mode,
      colo: edge.colo,
      location: edge.locationLabel,
      timezone: edge.timezone,
      localTime: edge.localTime,
      model,
      latencyMs: Math.max(1, Date.now() - startedAt),
      result,
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        code: 'VISION_FAILED',
        message: err instanceof Error ? err.message : 'Vision model failed to decode image.',
      },
      502,
    );
  }
});

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api/')) {
    const res = c.json(
      { ok: false, code: 'NOT_FOUND', message: 'API route not found.' },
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
