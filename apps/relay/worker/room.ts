import type { BaseWorkerEnv } from '@pwa-edge-host/pwa-kit/worker';
import { getLanguageLabel, normalizeLanguageCode } from './languages.js';

export interface RelayEnv extends BaseWorkerEnv {
  AI?: Ai;
  ROOMS?: DurableObjectNamespace;
  TURN_TOKEN_ID?: string;
  TURN_API_TOKEN?: string;
}

export interface PeerAttachment {
  clientId: string;
  name: string;
  lang: string;
  joinedAt: string;
}

export interface InterpreterTurn {
  id: string;
  senderId: string;
  senderName: string;
  sourceLang: string;
  sourceText: string;
  translations: Record<string, string>;
  colo: string;
  latencyMs: number;
  createdAt: string;
}

interface TurnRequestBody {
  clientId?: unknown;
  name?: unknown;
  sourceLang?: unknown;
  targetLang?: unknown;
  text?: unknown;
  audioBase64?: unknown;
}

interface ClientWsMessage {
  type?: unknown;
  lang?: unknown;
  name?: unknown;
  active?: unknown;
  to?: unknown;
  signal?: unknown;
  file?: unknown;
  voice?: unknown;
  id?: unknown;
  chunk?: unknown;
  index?: unknown;
  total?: unknown;
}

const MAX_TURNS_STORED = 60;
const MAX_TEXT_LENGTH = 1000;
const MAX_AUDIO_BASE64_LENGTH = 3_000_000; // ~2.2 MB audio clip

function sanitizeName(raw: unknown, fallback = 'Speaker'): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim().slice(0, 32);
  return trimmed.length > 0 ? trimmed : fallback;
}

function sanitizeClientId(raw: unknown): string {
  if (typeof raw === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

function readColo(request: Request): string {
  const cf = (request as Request & { cf?: { colo?: string } }).cf;
  return typeof cf?.colo === 'string' && cf.colo.length > 0 ? cf.colo : 'local';
}

function extractAiText(result: unknown): string {
  if (typeof result === 'string') {
    return result.trim();
  }
  if (result && typeof result === 'object') {
    const obj = result as Record<string, unknown>;
    if (typeof obj.response === 'string') {
      return obj.response.trim();
    }
    if (typeof obj.text === 'string') {
      return obj.text.trim();
    }
    if (typeof obj.translated_text === 'string') {
      return obj.translated_text.trim();
    }
  }
  return '';
}

export async function transcribeAudioEdge(
  ai: Ai | undefined,
  audioBase64: string,
  sourceLang: string,
): Promise<string> {
  if (!ai) {
    throw new Error('Workers AI binding (AI) is not configured.');
  }

  const cleaned = audioBase64.includes(',')
    ? audioBase64.slice(audioBase64.indexOf(',') + 1)
    : audioBase64;

  const result = await ai.run('@cf/openai/whisper-large-v3-turbo', {
    audio: cleaned,
    task: 'transcribe',
    language: sourceLang,
    vad_filter: true,
  });

  const transcript = extractAiText(result);
  if (!transcript) {
    throw new Error('No speech detected in audio clip.');
  }
  return transcript.slice(0, MAX_TEXT_LENGTH);
}

export async function translateTextEdge(
  ai: Ai | undefined,
  text: string,
  sourceLang: string,
  targetLang: string,
): Promise<string> {
  if (sourceLang === targetLang) {
    return text;
  }
  if (!ai) {
    return `[${targetLang.toUpperCase()} preview] ${text}`;
  }

  const sourceLabel = getLanguageLabel(sourceLang);
  const targetLabel = getLanguageLabel(targetLang);

  const messages = [
    {
      role: 'system',
      content:
        'You are a real-time spoken interpreter. Translate the user utterance naturally and accurately into the requested target language. Output ONLY the translated text with no quotes, labels, or explanations.',
    },
    {
      role: 'user',
      content: `Translate from ${sourceLabel} to ${targetLabel}:\n${text}`,
    },
  ];

  try {
    const result = await ai.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages,
      temperature: 0.1,
      max_tokens: 280,
    });
    const translated = extractAiText(result);
    if (translated.length > 0) {
      return translated;
    }
  } catch {
    const fallback = await ai.run('@cf/meta/llama-3.1-8b-instruct', {
      messages,
      temperature: 0.1,
      max_tokens: 280,
    });
    const translated = extractAiText(fallback);
    if (translated.length > 0) {
      return translated;
    }
  }

  return text;
}

export class InterpreterRoom {
  private readonly state: DurableObjectState;
  private readonly env: RelayEnv;
  private initialized = false;

  constructor(state: DurableObjectState, env: RelayEnv) {
    this.state = state;
    this.env = env;
  }

  private ensureSchema(): void {
    if (this.initialized) {
      return;
    }
    this.state.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS turns (
        id TEXT PRIMARY KEY,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        source_lang TEXT NOT NULL,
        source_text TEXT NOT NULL,
        translations_json TEXT NOT NULL,
        colo TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    this.state.storage.sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_turns_created_at ON turns(created_at)`,
    );
    this.initialized = true;
  }

  private listTurns(): InterpreterTurn[] {
    this.ensureSchema();
    const rows = this.state.storage.sql
      .exec(
        `SELECT id, sender_id, sender_name, source_lang, source_text, translations_json, colo, latency_ms, created_at
         FROM turns
         ORDER BY created_at ASC
         LIMIT ?`,
        MAX_TURNS_STORED,
      )
      .toArray();

    return rows.map((row) => {
      let translations: Record<string, string> = {};
      try {
        translations = JSON.parse(String(row.translations_json)) as Record<string, string>;
      } catch {
        translations = {};
      }
      return {
        id: String(row.id),
        senderId: String(row.sender_id),
        senderName: String(row.sender_name),
        sourceLang: String(row.source_lang),
        sourceText: String(row.source_text),
        translations,
        colo: String(row.colo),
        latencyMs: Number(row.latency_ms) || 0,
        createdAt: String(row.created_at),
      };
    });
  }

  private saveTurn(turn: InterpreterTurn): void {
    this.ensureSchema();
    this.state.storage.sql.exec(
      `INSERT INTO turns (id, sender_id, sender_name, source_lang, source_text, translations_json, colo, latency_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      turn.id,
      turn.senderId,
      turn.senderName,
      turn.sourceLang,
      turn.sourceText,
      JSON.stringify(turn.translations),
      turn.colo,
      turn.latencyMs,
      turn.createdAt,
    );

    // Keep only the latest MAX_TURNS_STORED rows in SQLite.
    this.state.storage.sql.exec(
      `DELETE FROM turns WHERE id NOT IN (
         SELECT id FROM turns ORDER BY created_at DESC LIMIT ?
       )`,
      MAX_TURNS_STORED,
    );
  }

  private getPeers(): PeerAttachment[] {
    const sockets = this.state.getWebSockets();
    const peers: PeerAttachment[] = [];
    for (const ws of sockets) {
      const attachment = ws.deserializeAttachment() as PeerAttachment | null;
      if (attachment && typeof attachment.clientId === 'string') {
        peers.push(attachment);
      }
    }
    return peers;
  }

  private sendToPeer(targetClientId: string, payload: unknown): boolean {
    const serialized = JSON.stringify(payload);
    let delivered = false;
    for (const ws of this.state.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as PeerAttachment | null;
      if (attachment?.clientId === targetClientId) {
        try {
          ws.send(serialized);
          delivered = true;
        } catch {
          // Ignore stale socket.
        }
      }
    }
    return delivered;
  }

  private broadcastExcept(senderWs: WebSocket, payload: unknown): void {
    const serialized = JSON.stringify(payload);
    for (const peerWs of this.state.getWebSockets()) {
      if (peerWs === senderWs) {
        continue;
      }
      try {
        peerWs.send(serialized);
      } catch {
        // Ignore stale sockets.
      }
    }
  }

  private broadcast(payload: unknown): void {
    const serialized = JSON.stringify(payload);
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.send(serialized);
      } catch {
        // Ignore stale sockets; close handler cleans them up.
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const colo = readColo(request);

    if (url.pathname === '/ws') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade.', { status: 426 });
      }

      const clientId = sanitizeClientId(url.searchParams.get('clientId'));
      const name = sanitizeName(url.searchParams.get('name'), 'Speaker');
      const lang = normalizeLanguageCode(url.searchParams.get('lang'), 'en');
      const roomCode = (url.searchParams.get('room') ?? '').toUpperCase();

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      const attachment: PeerAttachment = {
        clientId,
        name,
        lang,
        joinedAt: new Date().toISOString(),
      };

      this.state.acceptWebSocket(server, [clientId]);
      server.serializeAttachment(attachment);

      const peers = this.getPeers();
      const turns = this.listTurns();

      server.send(
        JSON.stringify({
          type: 'snapshot',
          room: roomCode,
          colo,
          peers,
          turns,
        }),
      );

      this.broadcast({
        type: 'peers',
        colo,
        peers,
      });

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/turn' && request.method === 'POST') {
      try {
        const startedAt = Date.now();
      let body: TurnRequestBody;
      try {
        body = (await request.json()) as TurnRequestBody;
      } catch {
        return Response.json(
          { ok: false, code: 'INVALID_JSON', message: 'Request body must be valid JSON.' },
          { status: 400 },
        );
      }

      const senderId = sanitizeClientId(body.clientId);
      const senderName = sanitizeName(body.name, 'Speaker');
      const sourceLang = normalizeLanguageCode(body.sourceLang, 'en');
      const explicitTarget =
        typeof body.targetLang === 'string' && body.targetLang.trim().length > 0
          ? normalizeLanguageCode(body.targetLang, '')
          : '';

      let sourceText = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_TEXT_LENGTH) : '';

      if (!sourceText && typeof body.audioBase64 === 'string' && body.audioBase64.length > 0) {
        if (body.audioBase64.length > MAX_AUDIO_BASE64_LENGTH) {
          return Response.json(
            {
              ok: false,
              code: 'AUDIO_TOO_LARGE',
              message: 'Audio clip is too large. Keep turns under ~20 seconds.',
            },
            { status: 413 },
          );
        }

        try {
          sourceText = await transcribeAudioEdge(this.env.AI, body.audioBase64, sourceLang);
        } catch (err) {
          return Response.json(
            {
              ok: false,
              code: 'TRANSCRIPTION_FAILED',
              message: err instanceof Error ? err.message : 'Unable to transcribe audio.',
            },
            { status: 422 },
          );
        }
      }

      if (!sourceText) {
        return Response.json(
          {
            ok: false,
            code: 'EMPTY_TURN',
            message: 'Provide either spoken audio or text.',
          },
          { status: 400 },
        );
      }

      // Translate in parallel for every distinct language currently in the room (+ optional explicit target).
      const targetLangs = new Set<string>();
      for (const peer of this.getPeers()) {
        if (peer.lang && peer.lang !== sourceLang) {
          targetLangs.add(peer.lang);
        }
      }
      if (explicitTarget && explicitTarget !== sourceLang) {
        targetLangs.add(explicitTarget);
      }

      const translations: Record<string, string> = {
        [sourceLang]: sourceText,
      };

      const entries = await Promise.all(
        Array.from(targetLangs).map(async (lang) => {
          try {
            const translated = await translateTextEdge(this.env.AI, sourceText, sourceLang, lang);
            return [lang, translated] as const;
          } catch (err) {
            return [lang, `[translation error: ${err instanceof Error ? err.message : 'failed'}]`] as const;
          }
        }),
      );

      for (const [lang, translated] of entries) {
        translations[lang] = translated;
      }

      const turn: InterpreterTurn = {
        id: crypto.randomUUID(),
        senderId,
        senderName,
        sourceLang,
        sourceText,
        translations,
        colo,
        latencyMs: Math.max(1, Date.now() - startedAt),
        createdAt: new Date().toISOString(),
      };

        this.saveTurn(turn);
        this.broadcast({ type: 'turn', turn });

        return Response.json({ ok: true, turn });
      } catch (err) {
        return Response.json(
          {
            ok: false,
            code: 'TURN_ERROR',
            message: err instanceof Error ? err.message : String(err),
          },
          { status: 500 },
        );
      }
    }

    if (url.pathname === '/clear' && request.method === 'POST') {
      this.ensureSchema();
      this.state.storage.sql.exec('DELETE FROM turns');
      this.broadcast({ type: 'cleared' });
      return Response.json({ ok: true });
    }

    return Response.json({ ok: false, code: 'NOT_FOUND', message: 'Room route not found.' }, { status: 404 });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string') {
      return;
    }

    let parsed: ClientWsMessage;
    try {
      parsed = JSON.parse(message) as ClientWsMessage;
    } catch {
      return;
    }

    const current = ws.deserializeAttachment() as PeerAttachment | null;
    if (!current) {
      return;
    }

    if (parsed.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      return;
    }

    if (parsed.type === 'set_lang') {
      const updated: PeerAttachment = {
        ...current,
        lang: normalizeLanguageCode(parsed.lang, current.lang),
        name: parsed.name !== undefined ? sanitizeName(parsed.name, current.name) : current.name,
      };
      ws.serializeAttachment(updated);
      this.broadcast({ type: 'peers', peers: this.getPeers() });
      return;
    }

    if (parsed.type === 'speaking') {
      this.broadcast({
        type: 'speaking',
        clientId: current.clientId,
        name: current.name,
        lang: current.lang,
        active: Boolean(parsed.active),
      });
      return;
    }

    if (parsed.type === 'rtc_signal') {
      const targetId = typeof parsed.to === 'string' ? parsed.to.trim() : '';
      if (!targetId || !parsed.signal || typeof parsed.signal !== 'object') {
        return;
      }
      this.sendToPeer(targetId, {
        type: 'rtc_signal',
        from: current.clientId,
        fromName: current.name,
        signal: parsed.signal,
      });
      return;
    }

    if (parsed.type === 'file_relay_start' && parsed.file && typeof parsed.file === 'object') {
      const fileObj = parsed.file as Record<string, unknown>;
      this.broadcastExcept(ws, {
        type: 'file_relay_start',
        from: current.clientId,
        fromName: current.name,
        file: {
          id: typeof fileObj.id === 'string' ? fileObj.id : crypto.randomUUID(),
          name: typeof fileObj.name === 'string' ? fileObj.name.slice(0, 140) : 'shared-file',
          size: Number(fileObj.size) || 0,
          mime: typeof fileObj.mime === 'string' ? fileObj.mime : 'application/octet-stream',
          totalChunks: Number(fileObj.totalChunks) || 1,
        },
      });
      return;
    }

    if (parsed.type === 'file_relay_chunk' && typeof parsed.id === 'string' && typeof parsed.chunk === 'string') {
      if (parsed.chunk.length > 200_000) {
        return;
      }
      this.broadcastExcept(ws, {
        type: 'file_relay_chunk',
        from: current.clientId,
        id: parsed.id,
        index: Number(parsed.index) || 0,
        total: Number(parsed.total) || 1,
        chunk: parsed.chunk,
      });
      return;
    }

    if (parsed.type === 'file_relay_end' && typeof parsed.id === 'string') {
      this.broadcastExcept(ws, {
        type: 'file_relay_end',
        from: current.clientId,
        id: parsed.id,
      });
      return;
    }

    if (parsed.type === 'voice_relay' && parsed.voice && typeof parsed.voice === 'object') {
      const voiceObj = parsed.voice as Record<string, unknown>;
      const dataUrl = typeof voiceObj.dataUrl === 'string' ? voiceObj.dataUrl : '';
      if (!dataUrl || dataUrl.length > 900_000) {
        return;
      }
      this.broadcastExcept(ws, {
        type: 'voice_relay',
        from: current.clientId,
        fromName: current.name,
        voice: {
          id: typeof voiceObj.id === 'string' ? voiceObj.id : crypto.randomUUID(),
          mime: typeof voiceObj.mime === 'string' ? voiceObj.mime : 'audio/webm',
          durationMs: Number(voiceObj.durationMs) || 0,
          dataUrl,
        },
      });
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
    this.broadcast({ type: 'peers', peers: this.getPeers() });
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // Already closed
    }
    this.broadcast({ type: 'peers', peers: this.getPeers() });
  }
}
