export interface AssetFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface BaseWorkerEnv {
  ASSETS?: AssetFetcher;
  APP_ENV?: string;
  APP_NAME?: string;
  PUBLIC_ORG_NAME?: string;
  APP_SIGNING_SECRET?: string;
  [key: string]: unknown;
}

export interface PublicAppConfig {
  app: string;
  name: string;
  env: string;
  org: string;
  signingConfigured: boolean;
}

const encoder = new TextEncoder();

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function getPublicConfig(env: BaseWorkerEnv, appSlug: string): PublicAppConfig {
  return {
    app: appSlug,
    name: readNonEmptyString(env.APP_NAME) ?? appSlug,
    env: readNonEmptyString(env.APP_ENV) ?? 'development',
    org: readNonEmptyString(env.PUBLIC_ORG_NAME) ?? 'Independent Edge Studio',
    signingConfigured: readNonEmptyString(env.APP_SIGNING_SECRET) !== undefined,
  };
}

async function importHmacKey(
  secret: string,
  usages: ('sign' | 'verify')[],
): Promise<CryptoKey> {
  const secretBytes = encoder.encode(secret);
  if (secretBytes.byteLength === 0) {
    throw new Error('HMAC secret must not be empty');
  }
  return crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages,
  );
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length === 0 || hex.length % 2 !== 0) {
    return null;
  }
  const buffer = new ArrayBuffer(hex.length / 2);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function signPayloadHmac(secret: string, payload: string): Promise<string> {
  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return bytesToHex(new Uint8Array(signature));
}

export async function verifyPayloadHmac(
  secret: string,
  payload: string,
  signatureHex: string,
): Promise<boolean> {
  const sigBytes = hexToBytes(signatureHex);
  if (!sigBytes) {
    return false;
  }
  const key = await importHmacKey(secret, ['verify']);
  return crypto.subtle.verify('HMAC', key, sigBytes, encoder.encode(payload));
}

export function applySecurityHeaders(headers: Headers): Headers {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Frame-Options', 'DENY');
  return headers;
}
