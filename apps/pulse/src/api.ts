import type { PublicAppConfig } from '@pwa-edge-host/pwa-kit';

export interface EdgeHealthResponse {
  ok: boolean;
  app: string;
  env: string;
  timestamp: string;
  colo: string;
  runtime: string;
}

export interface SignSuccessResponse {
  ok: true;
  id: string;
  signedAt: string;
  colo: string;
  verified: boolean;
  signature: string;
}

export interface ApiErrorResponse {
  ok: false;
  code?: string;
  offline?: boolean;
  message?: string;
  error?: string;
}

export async function fetchEdgeStatus(): Promise<{
  health: EdgeHealthResponse;
  config: PublicAppConfig;
  latencyMs: number;
}> {
  const started = performance.now();
  const [healthRes, configRes] = await Promise.all([
    fetch('/api/health', { cache: 'no-store' }),
    fetch('/api/config', { cache: 'no-store' }),
  ]);
  const latencyMs = Math.max(1, Math.round(performance.now() - started));

  if (!healthRes.ok || !configRes.ok) {
    throw new Error(`Edge returned HTTP ${healthRes.status}/${configRes.status}`);
  }

  const [health, config] = (await Promise.all([
    healthRes.json(),
    configRes.json(),
  ])) as [EdgeHealthResponse, PublicAppConfig];

  return { health, config, latencyMs };
}

export async function signNoteAtEdge(
  id: string,
  text: string,
): Promise<SignSuccessResponse | ApiErrorResponse> {
  const res = await fetch('/api/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, text }),
  });

  const payload = (await res.json()) as SignSuccessResponse | ApiErrorResponse;
  return payload;
}
