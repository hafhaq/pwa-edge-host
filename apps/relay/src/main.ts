import './style.css';
import { registerPwaServiceWorker } from '@pwa-edge-host/pwa-kit';
import { renderSVG } from 'uqr';
import {
  WebRtcMesh,
  type IncomingFileTransfer,
  type RtcSignalPayload,
} from './webrtc.js';

interface LanguageOption {
  code: string;
  label: string;
  nativeLabel: string;
  speechLang: string;
}

interface PeerInfo {
  clientId: string;
  name: string;
  lang: string;
}

interface TurnItem {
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

const DEFAULT_LANGUAGES: LanguageOption[] = [
  { code: 'en', label: 'English', nativeLabel: 'English', speechLang: 'en-US' },
  { code: 'es', label: 'Spanish', nativeLabel: 'Español', speechLang: 'es-ES' },
  { code: 'ja', label: 'Japanese', nativeLabel: '日本語', speechLang: 'ja-JP' },
  { code: 'fr', label: 'French', nativeLabel: 'Français', speechLang: 'fr-FR' },
  { code: 'ko', label: 'Korean', nativeLabel: '한국어', speechLang: 'ko-KR' },
  { code: 'zh', label: 'Mandarin', nativeLabel: '中文', speechLang: 'zh-CN' },
  { code: 'de', label: 'German', nativeLabel: 'Deutsch', speechLang: 'de-DE' },
  { code: 'ar', label: 'Arabic', nativeLabel: 'العربية', speechLang: 'ar-SA' },
  { code: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी', speechLang: 'hi-IN' },
  { code: 'pt', label: 'Portuguese', nativeLabel: 'Português', speechLang: 'pt-BR' },
  { code: 'it', label: 'Italian', nativeLabel: 'Italiano', speechLang: 'it-IT' },
  { code: 'ru', label: 'Russian', nativeLabel: 'Русский', speechLang: 'ru-RU' },
];

const STORAGE_CLIENT_ID = 'relay.clientId.v1';
const STORAGE_MY_LANG = 'relay.myLang.v1';
const STORAGE_TARGET_LANG = 'relay.targetLang.v1';
const STORAGE_ROOM = 'relay.room.v1';

const edgeMetaEl = document.getElementById('edge-meta') as HTMLParagraphElement;
const liveDotEl = document.getElementById('live-dot') as HTMLSpanElement;
const roomCodeLabelEl = document.getElementById('room-code-label') as HTMLSpanElement;
const roomPillBtn = document.getElementById('room-pill') as HTMLButtonElement;
const shareBtn = document.getElementById('share-btn') as HTMLButtonElement;
const myLangSelect = document.getElementById('my-lang') as HTMLSelectElement;
const soloTargetSelect = document.getElementById('solo-target-lang') as HTMLSelectElement;
const ttsToggleBtn = document.getElementById('tts-toggle') as HTMLButtonElement;
const peersSummaryEl = document.getElementById('peers-summary') as HTMLSpanElement;
const joinOtherBtn = document.getElementById('join-other-btn') as HTMLButtonElement;
const clearBtn = document.getElementById('clear-btn') as HTMLButtonElement;
const feedEl = document.getElementById('feed') as HTMLElement;
const emptyStateEl = document.getElementById('empty-state') as HTMLDivElement;
const speakingBannerEl = document.getElementById('speaking-banner') as HTMLDivElement;
const errorBannerEl = document.getElementById('error-banner') as HTMLDivElement;
const textForm = document.getElementById('text-form') as HTMLFormElement;
const textInput = document.getElementById('text-input') as HTMLInputElement;
const modeToggleBtn = document.getElementById('mode-toggle') as HTMLButtonElement;
const pttBtn = document.getElementById('ptt-btn') as HTMLButtonElement;
const pttLabelEl = document.getElementById('ptt-label') as HTMLSpanElement;
const pttSubEl = document.getElementById('ptt-sub') as HTMLSpanElement;
const newRoomBtn = document.getElementById('new-room-btn') as HTMLButtonElement;

const shareDialog = document.getElementById('share-dialog') as HTMLDialogElement;
const closeShareBtn = document.getElementById('close-share') as HTMLButtonElement;
const modalRoomCodeEl = document.getElementById('modal-room-code') as HTMLSpanElement;
const qrContainerEl = document.getElementById('qr-container') as HTMLDivElement;
const copyLinkBtn = document.getElementById('copy-link-btn') as HTMLButtonElement;
const nativeShareBtn = document.getElementById('native-share-btn') as HTMLButtonElement;

const joinDialog = document.getElementById('join-dialog') as HTMLDialogElement;
const joinForm = document.getElementById('join-form') as HTMLFormElement;
const closeJoinBtn = document.getElementById('close-join') as HTMLButtonElement;
const joinCodeInput = document.getElementById('join-code-input') as HTMLInputElement;

const voiceP2pBtn = document.getElementById('voice-p2p-btn') as HTMLButtonElement;
const screenP2pBtn = document.getElementById('screen-p2p-btn') as HTMLButtonElement;
const fileP2pBtn = document.getElementById('file-p2p-btn') as HTMLButtonElement;
const p2pStatusEl = document.getElementById('p2p-status') as HTMLButtonElement;
const diagDialog = document.getElementById('diag-dialog') as HTMLDialogElement;
const closeDiagBtn = document.getElementById('close-diag') as HTMLButtonElement;
const diagOutputEl = document.getElementById('diag-output') as HTMLPreElement;
const forceTurnBtn = document.getElementById('force-turn-btn') as HTMLButtonElement;
const refreshDiagBtn = document.getElementById('refresh-diag-btn') as HTMLButtonElement;
const p2pFileInput = document.getElementById('p2p-file-input') as HTMLInputElement;
const videoStageEl = document.getElementById('video-stage') as HTMLElement;
const videoStageLabelEl = document.getElementById('video-stage-label') as HTMLSpanElement;
const videoCloseBtn = document.getElementById('video-close-btn') as HTMLButtonElement;
const remoteVideoEl = document.getElementById('remote-video') as HTMLVideoElement;
const transferBarEl = document.getElementById('transfer-bar') as HTMLDivElement;
const transferLabelEl = document.getElementById('transfer-label') as HTMLSpanElement;
const transferFillEl = document.getElementById('transfer-fill') as HTMLDivElement;

function getOrCreateClientId(): string {
  const existing = localStorage.getItem(STORAGE_CLIENT_ID);
  if (existing && existing.length >= 6) {
    return existing;
  }
  const fresh = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  localStorage.setItem(STORAGE_CLIENT_ID, fresh);
  return fresh;
}

const clientId = getOrCreateClientId();
let myLang = localStorage.getItem(STORAGE_MY_LANG) || 'en';
let soloTargetLang = localStorage.getItem(STORAGE_TARGET_LANG) || (myLang === 'ja' ? 'en' : 'ja');
let autoSpeak = true;
let currentRoom = '';
let currentColo = 'edge';
let peers: PeerInfo[] = [];
let turns: TurnItem[] = [];
let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;

let mediaRecorder: MediaRecorder | null = null;
let audioChunks: Blob[] = [];
let recordingStartedAt = 0;
let isRecording = false;
let isUploading = false;
let liveVoiceMode = false;
let voiceRelayMode = false;
let sharedFiles: IncomingFileTransfer[] = [];
const wsIncomingFiles = new Map<
  string,
  {
    fromId: string;
    fromName: string;
    name: string;
    size: number;
    mime: string;
    totalChunks: number;
    chunks: Uint8Array[];
    receivedCount: number;
  }
>();

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const SAFE_PREVIEW_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const SAFE_AUDIO_MIMES = new Set(['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav']);

function toSafeBlobUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'blob:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function decodeSafeAudioDataUrl(
  rawDataUrl: string,
  rawMime: string,
): { blob: Blob; url: string; mime: string } | null {
  const match = /^data:(audio\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    rawDataUrl.trim(),
  );
  if (!match) {
    return null;
  }
  const baseMime = (rawMime.split(';')[0] || match[1] || 'audio/webm').trim().toLowerCase();
  const safeMime = SAFE_AUDIO_MIMES.has(baseMime) ? baseMime : 'audio/webm';
  try {
    const bytes = base64ToUint8(match[2]!.replace(/\s+/g, ''));
    const blob = new Blob([bytes as BlobPart], { type: safeMime });
    return { blob, url: URL.createObjectURL(blob), mime: safeMime };
  } catch {
    return null;
  }
}

const WS_FILE_CHUNK_BYTES = 64 * 1024;
const MAX_WS_RELAY_FILE_BYTES = 25 * 1024 * 1024; // 25 MB chunked relay over DO WebSocket

const rtcMesh = new WebRtcMesh(clientId, {
  sendSignal: (to, signal) => {
    sendWs({ type: 'rtc_signal', to, signal });
  },
  onStatusChange: (connected, _total, stateLabel) => {
    p2pStatusEl.textContent = stateLabel;
    p2pStatusEl.classList.toggle('online', connected > 0);
  },
  onRemoteVideo: (_peerId, peerName, stream) => {
    if (stream) {
      remoteVideoEl.srcObject = stream;
      videoStageLabelEl.textContent = `${peerName} · Live Screen/Video`;
      videoStageEl.hidden = false;
      void remoteVideoEl.play().catch(() => {});
    } else {
      remoteVideoEl.srcObject = null;
      videoStageEl.hidden = true;
    }
  },
  onFileProgress: (progress) => {
    if (!progress) {
      transferBarEl.hidden = true;
      return;
    }
    transferBarEl.hidden = false;
    transferLabelEl.textContent = `${progress.direction === 'send' ? 'Sending' : 'Receiving'} ${progress.name} (${progress.percent}%)`;
    transferFillEl.style.width = `${progress.percent}%`;
  },
  onFileReceived: (file) => {
    sharedFiles.push(file);
    renderFeed();
  },
  onError: (message) => {
    showError(message);
  },
});

function getLangOption(code: string): LanguageOption {
  return DEFAULT_LANGUAGES.find((l) => l.code === code) ?? DEFAULT_LANGUAGES[0]!;
}

function populateLanguageSelects(): void {
  myLangSelect.innerHTML = '';
  soloTargetSelect.innerHTML = '';

  for (const lang of DEFAULT_LANGUAGES) {
    const opt1 = document.createElement('option');
    opt1.value = lang.code;
    opt1.textContent = `${lang.label} (${lang.nativeLabel})`;
    myLangSelect.appendChild(opt1);

    const opt2 = document.createElement('option');
    opt2.value = lang.code;
    opt2.textContent = `${lang.label} (${lang.nativeLabel})`;
    soloTargetSelect.appendChild(opt2);
  }

  myLangSelect.value = myLang;
  soloTargetSelect.value = soloTargetLang;
}

function showError(message: string): void {
  if (!message) {
    errorBannerEl.hidden = true;
    errorBannerEl.textContent = '';
    return;
  }
  errorBannerEl.textContent = message;
  errorBannerEl.hidden = false;
  window.setTimeout(() => {
    if (errorBannerEl.textContent === message) {
      errorBannerEl.hidden = true;
    }
  }, 5000);
}

function speakText(text: string, langCode: string): void {
  if (!('speechSynthesis' in window) || !text.trim()) {
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = getLangOption(langCode).speechLang;
    utterance.rate = 1.02;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore TTS errors on restricted mobile contexts.
  }
}

function renderPeers(): void {
  const count = peers.length;
  const langs = Array.from(new Set(peers.map((p) => p.lang.toUpperCase()))).join(' · ');
  peersSummaryEl.textContent =
    count === 0
      ? 'Connecting to room…'
      : `${count} ${count === 1 ? 'phone' : 'phones'} live${langs ? ` (${langs})` : ''}`;
  edgeMetaEl.textContent = `PoP ${currentColo.toUpperCase()} · ${count || 1} connected`;
}

function pickDisplayForTurn(turn: TurnItem): { primary: string; primaryLang: string; secondary: string | null; secondaryLang: string | null } {
  const isMine = turn.senderId === clientId;

  if (isMine) {
    // Show what it translated into for the other person (or solo target) prominently!
    const otherLangs = Object.keys(turn.translations).filter((l) => l !== turn.sourceLang);
    const chosenTarget = otherLangs.includes(soloTargetLang)
      ? soloTargetLang
      : otherLangs[0];
    if (chosenTarget && turn.translations[chosenTarget]) {
      return {
        primary: turn.translations[chosenTarget],
        primaryLang: chosenTarget,
        secondary: turn.sourceText,
        secondaryLang: turn.sourceLang,
      };
    }
    return {
      primary: turn.sourceText,
      primaryLang: turn.sourceLang,
      secondary: null,
      secondaryLang: null,
    };
  }

  // Incoming from another speaker: show MY language big and bold.
  const myTranslation = turn.translations[myLang];
  if (myTranslation && turn.sourceLang !== myLang) {
    return {
      primary: myTranslation,
      primaryLang: myLang,
      secondary: turn.sourceText,
      secondaryLang: turn.sourceLang,
    };
  }

  return {
    primary: turn.sourceText,
    primaryLang: turn.sourceLang,
    secondary: null,
    secondaryLang: null,
  };
}

function renderFeed(): void {
  const cards = feedEl.querySelectorAll('.turn-card, .file-card');
  cards.forEach((el) => el.remove());

  emptyStateEl.hidden = turns.length > 0 || sharedFiles.length > 0;

  for (const turn of turns) {
    const isMine = turn.senderId === clientId;
    const display = pickDisplayForTurn(turn);

    const card = document.createElement('article');
    card.className = `turn-card${isMine ? ' mine' : ''}`;

    const meta = document.createElement('div');
    meta.className = 'turn-meta';
    const speaker = document.createElement('span');
    speaker.className = 'turn-speaker';
    speaker.textContent = isMine
      ? `You (${turn.sourceLang.toUpperCase()} → ${display.primaryLang.toUpperCase()})`
      : `${turn.senderName} (${turn.sourceLang.toUpperCase()} → ${display.primaryLang.toUpperCase()})`;

    const time = document.createElement('span');
    time.className = 'mono';
    time.textContent = `${turn.colo.toUpperCase()} · ${turn.latencyMs}ms`;
    meta.append(speaker, time);

    const primaryEl = document.createElement('p');
    primaryEl.className = 'turn-primary';
    primaryEl.textContent = display.primary;

    card.append(meta, primaryEl);

    if (display.secondary) {
      const secondaryEl = document.createElement('p');
      secondaryEl.className = 'turn-secondary';
      secondaryEl.textContent = `${display.secondaryLang?.toUpperCase()}: ${display.secondary}`;
      card.appendChild(secondaryEl);
    }

    const footer = document.createElement('div');
    footer.className = 'turn-footer';
    const ts = document.createElement('span');
    ts.textContent = new Date(turn.createdAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'speak-mini-btn';
    playBtn.textContent = 'Speak';
    playBtn.addEventListener('click', () => {
      speakText(display.primary, display.primaryLang);
    });

    footer.append(ts, playBtn);
    card.appendChild(footer);
    feedEl.appendChild(card);
  }

  for (const file of sharedFiles) {
    const card = document.createElement('article');
    card.className = 'file-card';

    const meta = document.createElement('div');
    meta.className = 'turn-meta';
    const who = document.createElement('span');
    who.className = 'turn-speaker';
    who.textContent = `${file.fromName} · P2P File`;
    const size = document.createElement('span');
    size.className = 'mono';
    size.textContent = `${(file.size / 1024).toFixed(1)} KB`;
    meta.append(who, size);
    card.appendChild(meta);

    const nameEl = document.createElement('p');
    nameEl.className = 'turn-primary';
    nameEl.textContent = file.name;
    card.appendChild(nameEl);

    const safeUrl = toSafeBlobUrl(file.url);
    const normalizedMime = file.mime.split(';')[0]?.trim().toLowerCase() ?? '';

    if (safeUrl && SAFE_PREVIEW_IMAGE_MIMES.has(normalizedMime)) {
      const img = document.createElement('img');
      img.className = 'file-preview-img';
      img.src = safeUrl;
      img.alt = file.name;
      card.appendChild(img);
    } else if (safeUrl && SAFE_AUDIO_MIMES.has(normalizedMime)) {
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.src = safeUrl;
      audio.style.width = '100%';
      card.appendChild(audio);
    }

    if (safeUrl) {
      const dl = document.createElement('a');
      dl.className = 'file-download-link';
      dl.href = safeUrl;
      dl.download = file.name;
      dl.textContent = 'Save File';
      card.appendChild(dl);
    }

    feedEl.appendChild(card);
  }

  feedEl.scrollTop = feedEl.scrollHeight;
}

function setRoomUrl(code: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  window.history.replaceState({}, '', url.toString());
  localStorage.setItem(STORAGE_ROOM, code);
  roomCodeLabelEl.textContent = code;
}

function getInviteUrl(): string {
  const url = new URL(window.location.origin);
  url.searchParams.set('room', currentRoom);
  return url.toString();
}

function connectRoom(code: string): void {
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }

  currentRoom = code;
  setRoomUrl(code);
  liveDotEl.classList.remove('connected');
  edgeMetaEl.textContent = 'Connecting to edge room…';

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${window.location.host}/api/rooms/${encodeURIComponent(code)}/ws?clientId=${encodeURIComponent(clientId)}&lang=${encodeURIComponent(myLang)}&name=${encodeURIComponent(`Phone-${clientId.slice(0, 4).toUpperCase()}`)}`;

  const ws = new WebSocket(wsUrl);
  socket = ws;

  ws.onopen = () => {
    liveDotEl.classList.add('connected');
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      if (msg.type === 'snapshot') {
        if (typeof msg.colo === 'string') {
          currentColo = msg.colo;
        }
        peers = Array.isArray(msg.peers) ? (msg.peers as PeerInfo[]) : [];
        turns = Array.isArray(msg.turns) ? (msg.turns as TurnItem[]) : [];
        rtcMesh.syncPeers(peers);
        renderPeers();
        renderFeed();
      } else if (msg.type === 'peers') {
        if (typeof msg.colo === 'string') {
          currentColo = msg.colo;
        }
        peers = Array.isArray(msg.peers) ? (msg.peers as PeerInfo[]) : [];
        rtcMesh.syncPeers(peers);
        renderPeers();
      } else if (msg.type === 'rtc_signal' && msg.signal && typeof msg.from === 'string') {
        void rtcMesh.handleSignal(
          msg.from,
          typeof msg.fromName === 'string' ? msg.fromName : 'Peer',
          msg.signal as RtcSignalPayload,
        );
      } else if (msg.type === 'file_relay_start' && msg.file && typeof msg.file === 'object') {
        const f = msg.file as Record<string, unknown>;
        const id = typeof f.id === 'string' ? f.id : '';
        if (id) {
          wsIncomingFiles.set(id, {
            fromId: typeof msg.from === 'string' ? msg.from : 'peer',
            fromName: typeof msg.fromName === 'string' ? `${msg.fromName} (Edge Relay)` : 'Peer (Edge Relay)',
            name: typeof f.name === 'string' ? f.name : 'shared-file',
            size: Number(f.size) || 0,
            mime: typeof f.mime === 'string' ? f.mime : 'application/octet-stream',
            totalChunks: Math.max(1, Number(f.totalChunks) || 1),
            chunks: [],
            receivedCount: 0,
          });
          transferBarEl.hidden = false;
          transferLabelEl.textContent = `Receiving ${String(f.name ?? 'file')} (0%)`;
          transferFillEl.style.width = '0%';
        }
      } else if (msg.type === 'file_relay_chunk' && typeof msg.id === 'string' && typeof msg.chunk === 'string') {
        const state = wsIncomingFiles.get(msg.id);
        if (state) {
          state.chunks.push(base64ToUint8(msg.chunk));
          state.receivedCount += 1;
          const pct = Math.min(100, Math.round((state.receivedCount / state.totalChunks) * 100));
          transferBarEl.hidden = false;
          transferLabelEl.textContent = `Receiving ${state.name} (${pct}%)`;
          transferFillEl.style.width = `${pct}%`;
        }
      } else if (msg.type === 'file_relay_end' && typeof msg.id === 'string') {
        const state = wsIncomingFiles.get(msg.id);
        if (state) {
          const blob = new Blob(state.chunks as BlobPart[], { type: state.mime });
          const url = URL.createObjectURL(blob);
          wsIncomingFiles.delete(msg.id);
          transferBarEl.hidden = true;
          sharedFiles.push({
            id: msg.id,
            fromId: state.fromId,
            fromName: state.fromName,
            name: state.name,
            size: blob.size,
            mime: state.mime,
            blob,
            url,
            receivedAt: new Date().toISOString(),
          });
          renderFeed();
        }
      } else if (msg.type === 'voice_relay' && msg.voice && typeof msg.voice === 'object') {
        const v = msg.voice as Record<string, unknown>;
        const dataUrl = typeof v.dataUrl === 'string' ? v.dataUrl : '';
        const decoded = decodeSafeAudioDataUrl(
          dataUrl,
          typeof v.mime === 'string' ? v.mime : 'audio/webm',
        );
        if (decoded) {
          // Auto-play incoming walkie-talkie voice immediately + show playable card.
          const player = new Audio(decoded.url);
          void player.play().catch(() => {});
          sharedFiles.push({
            id: typeof v.id === 'string' ? v.id : crypto.randomUUID(),
            fromId: typeof msg.from === 'string' ? msg.from : 'peer',
            fromName: typeof msg.fromName === 'string' ? `${msg.fromName} · Walkie-Talkie` : 'Peer · Walkie-Talkie',
            name: `Voice clip (${Math.max(1, Math.round((Number(v.durationMs) || 1000) / 1000))}s)`,
            size: decoded.blob.size,
            mime: decoded.mime,
            blob: decoded.blob,
            url: decoded.url,
            receivedAt: new Date().toISOString(),
          });
          renderFeed();
        }
      } else if (msg.type === 'turn' && msg.turn) {
        const turn = msg.turn as TurnItem;
        if (!turns.some((t) => t.id === turn.id)) {
          turns.push(turn);
          renderFeed();
          if (autoSpeak && turn.senderId !== clientId) {
            const display = pickDisplayForTurn(turn);
            speakText(display.primary, display.primaryLang);
          }
        }
      } else if (msg.type === 'cleared') {
        turns = [];
        renderFeed();
      } else if (msg.type === 'speaking') {
        if (msg.clientId !== clientId && msg.active) {
          speakingBannerEl.textContent = `${String(msg.name ?? 'Peer')} is talking (${String(msg.lang ?? '').toUpperCase()})…`;
          speakingBannerEl.hidden = false;
        } else {
          speakingBannerEl.hidden = true;
        }
      }
    } catch {
      // Ignore malformed frames.
    }
  };

  ws.onclose = () => {
    liveDotEl.classList.remove('connected');
    edgeMetaEl.textContent = 'Reconnecting to edge…';
    reconnectTimer = window.setTimeout(() => {
      if (currentRoom === code) {
        connectRoom(code);
      }
    }, 2000);
  };
}

async function createAndJoinNewRoom(): Promise<void> {
  try {
    const res = await fetch('/api/rooms', { method: 'POST' });
    const data = (await res.json()) as { ok: boolean; code?: string; colo?: string };
    if (data.ok && data.code) {
      if (data.colo) {
        currentColo = data.colo;
      }
      connectRoom(data.code);
      return;
    }
  } catch {
    // Fallback client-generated code if offline
  }
  const fallback = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  connectRoom(fallback);
}

function sendWs(payload: Record<string, unknown>): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

async function submitTurn(payload: { text?: string; audioBase64?: string }): Promise<void> {
  if (!currentRoom || isUploading) {
    return;
  }
  isUploading = true;
  pttBtn.classList.add('busy');
  pttLabelEl.textContent = 'TRANSLATING…';
  pttSubEl.textContent = 'Edge GPU working';
  showError('');

  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(currentRoom)}/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId,
        name: `Phone-${clientId.slice(0, 4).toUpperCase()}`,
        sourceLang: myLang,
        targetLang: soloTargetLang,
        ...payload,
      }),
    });
    const data = (await res.json()) as { ok: boolean; message?: string; turn?: TurnItem };
    if (!res.ok || !data.ok) {
      showError(data.message ?? 'Translation failed.');
      return;
    }
    if (data.turn && !turns.some((t) => t.id === data.turn!.id)) {
      turns.push(data.turn);
      renderFeed();
    }
  } catch {
    showError('Network error reaching Cloudflare Edge.');
  } finally {
    isUploading = false;
    pttBtn.classList.remove('busy');
    pttLabelEl.textContent = 'HOLD TO TALK';
    pttSubEl.textContent = 'Whisper + Llama Edge';
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

async function startRecording(): Promise<void> {
  if (isRecording || isUploading) {
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    showError('Microphone recording not supported here — tap Type to send text.');
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

    const recorder = preferredMime
      ? new MediaRecorder(stream, { mimeType: preferredMime })
      : new MediaRecorder(stream);

    audioChunks = [];
    recordingStartedAt = Date.now();
    isRecording = true;
    mediaRecorder = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        audioChunks.push(ev.data);
      }
    };

    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      sendWs({ type: 'speaking', active: false });

      const durationMs = Date.now() - recordingStartedAt;
      if (durationMs < 250 || audioChunks.length === 0) {
        pttLabelEl.textContent = 'HOLD TO TALK';
        pttSubEl.textContent = 'Hold a bit longer to speak';
        return;
      }

      const blob = new Blob(audioChunks, { type: recorder.mimeType || 'audio/webm' });
      const audioBase64 = await blobToBase64(blob);
      if (voiceRelayMode) {
        voiceRelayMode = false;
        sendWs({
          type: 'voice_relay',
          voice: {
            id: crypto.randomUUID(),
            mime: blob.type || 'audio/webm',
            durationMs,
            dataUrl: audioBase64,
          },
        });
        pttLabelEl.textContent = 'HOLD TO TALK (LIVE)';
        pttSubEl.textContent = 'Sent via Edge Voice Relay';
        return;
      }
      await submitTurn({ audioBase64 });
    };

    recorder.start();
    if ('vibrate' in navigator) {
      navigator.vibrate(15);
    }
    pttBtn.classList.add('recording');
    pttLabelEl.textContent = 'LISTENING…';
    pttSubEl.textContent = 'Release to translate';
    sendWs({ type: 'speaking', active: true });
  } catch {
    showError('Microphone permission denied. Allow mic access or tap Type.');
  }
}

function stopRecording(): void {
  if (!isRecording || !mediaRecorder) {
    return;
  }
  isRecording = false;
  pttBtn.classList.remove('recording');
  if (mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
}

function openShareModal(): void {
  const url = getInviteUrl();
  modalRoomCodeEl.textContent = currentRoom;
  qrContainerEl.innerHTML = renderSVG(url, { border: 2 });
  nativeShareBtn.hidden = typeof navigator.share !== 'function';
  shareDialog.showModal();
}

// Event wiring
myLangSelect.addEventListener('change', () => {
  myLang = myLangSelect.value;
  localStorage.setItem(STORAGE_MY_LANG, myLang);
  sendWs({ type: 'set_lang', lang: myLang });
  renderFeed();
});

soloTargetSelect.addEventListener('change', () => {
  soloTargetLang = soloTargetSelect.value;
  localStorage.setItem(STORAGE_TARGET_LANG, soloTargetLang);
  renderFeed();
});

ttsToggleBtn.addEventListener('click', () => {
  autoSpeak = !autoSpeak;
  ttsToggleBtn.classList.toggle('active', autoSpeak);
  ttsToggleBtn.setAttribute('aria-pressed', String(autoSpeak));
});

modeToggleBtn.addEventListener('click', () => {
  const showingText = !textForm.hidden;
  textForm.hidden = showingText;
  modeToggleBtn.textContent = showingText ? 'Type' : 'Voice';
  if (!textForm.hidden) {
    textInput.focus();
  }
});

textForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const value = textInput.value.trim();
  if (!value) {
    return;
  }
  textInput.value = '';
  await submitTurn({ text: value });
});

pttBtn.addEventListener('pointerdown', (ev) => {
  ev.preventDefault();
  pttBtn.setPointerCapture(ev.pointerId);
  if (liveVoiceMode) {
    if (rtcMesh.getConnectedPeerCount() > 0) {
      rtcMesh.setMicTransmitting(true);
      pttBtn.classList.add('recording');
      pttLabelEl.textContent = 'LIVE ON AIR';
      pttSubEl.textContent = 'Direct P2P WebRTC audio';
      sendWs({ type: 'speaking', active: true });
      if ('vibrate' in navigator) {
        navigator.vibrate(15);
      }
      return;
    }
    // 5G/strict NAT fallback: record walkie-talkie clip and relay live over Durable Object WebSocket.
    voiceRelayMode = true;
    void startRecording();
    return;
  }
  void startRecording();
});

pttBtn.addEventListener('pointerup', (ev) => {
  ev.preventDefault();
  if (liveVoiceMode && !voiceRelayMode) {
    rtcMesh.setMicTransmitting(false);
    pttBtn.classList.remove('recording');
    pttLabelEl.textContent = 'HOLD TO TALK (LIVE)';
    pttSubEl.textContent = 'Direct P2P + 5G Edge Relay';
    sendWs({ type: 'speaking', active: false });
    return;
  }
  stopRecording();
});

pttBtn.addEventListener('pointercancel', () => {
  if (liveVoiceMode && !voiceRelayMode) {
    rtcMesh.setMicTransmitting(false);
    pttBtn.classList.remove('recording');
    pttLabelEl.textContent = 'HOLD TO TALK (LIVE)';
    pttSubEl.textContent = 'Direct P2P + 5G Edge Relay';
    sendWs({ type: 'speaking', active: false });
    return;
  }
  stopRecording();
});

voiceP2pBtn.addEventListener('click', async () => {
  if (liveVoiceMode) {
    liveVoiceMode = false;
    rtcMesh.disableVoice();
    voiceP2pBtn.classList.remove('active');
    voiceP2pBtn.textContent = 'Live Voice';
    pttLabelEl.textContent = 'HOLD TO TALK';
    pttSubEl.textContent = 'Whisper + Llama Edge';
  } else {
    // Open mic immediately when Live Voice is toggled ON so guests hear you right away.
    const ok = await rtcMesh.enableVoice(true);
    if (ok) {
      liveVoiceMode = true;
      voiceP2pBtn.classList.add('active');
      voiceP2pBtn.textContent = 'Mic: LIVE';
      pttLabelEl.textContent = 'HOLD FOR CLIP';
      pttSubEl.textContent = 'Live mic ON · Hold for voice clip';
    }
  }
});

screenP2pBtn.addEventListener('click', async () => {
  if (rtcMesh.isScreenSharing()) {
    rtcMesh.stopScreenShare();
    screenP2pBtn.classList.remove('active');
    screenP2pBtn.textContent = 'Screen';
  } else {
    const stream = await rtcMesh.startScreenShare();
    if (stream) {
      screenP2pBtn.classList.add('active');
      screenP2pBtn.textContent = 'Stop Share';
      remoteVideoEl.srcObject = stream;
      videoStageLabelEl.textContent = 'You · Broadcasting Screen/Video';
      videoStageEl.hidden = false;
      void remoteVideoEl.play().catch(() => {});
    }
  }
});

videoCloseBtn.addEventListener('click', () => {
  videoStageEl.hidden = true;
});

fileP2pBtn.addEventListener('click', () => {
  p2pFileInput.click();
});

p2pFileInput.addEventListener('change', async () => {
  const file = p2pFileInput.files?.[0];
  p2pFileInput.value = '';
  if (!file) {
    return;
  }

  let sent = await rtcMesh.sendFileP2P(file);
  let viaRelay = false;

  if (!sent) {
    if (peers.length <= 1) {
      showError('No other device is in this room yet — share the QR code first.');
      return;
    }
    if (file.size > MAX_WS_RELAY_FILE_BYTES) {
      showError('Edge Relay supports files up to 25 MB on cellular networks.');
      return;
    }

    const fileId = crypto.randomUUID();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const totalChunks = Math.max(1, Math.ceil(bytes.length / WS_FILE_CHUNK_BYTES));

    sendWs({
      type: 'file_relay_start',
      file: {
        id: fileId,
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
        totalChunks,
      },
    });

    for (let i = 0; i < totalChunks; i += 1) {
      const slice = bytes.subarray(i * WS_FILE_CHUNK_BYTES, (i + 1) * WS_FILE_CHUNK_BYTES);
      sendWs({
        type: 'file_relay_chunk',
        id: fileId,
        index: i,
        total: totalChunks,
        chunk: uint8ToBase64(slice),
      });
      const pct = Math.min(100, Math.round(((i + 1) / totalChunks) * 100));
      transferBarEl.hidden = false;
      transferLabelEl.textContent = `Sending ${file.name} (${pct}%)`;
      transferFillEl.style.width = `${pct}%`;
      if (i % 4 === 3) {
        await new Promise((r) => window.setTimeout(r, 15));
      }
    }

    sendWs({ type: 'file_relay_end', id: fileId });
    transferBarEl.hidden = true;
    sent = true;
    viaRelay = true;
  }

  if (sent) {
    sharedFiles.push({
      id: crypto.randomUUID(),
      fromId: clientId,
      fromName: viaRelay ? 'You (Edge Relay)' : 'You',
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      blob: file,
      url: URL.createObjectURL(file),
      receivedAt: new Date().toISOString(),
    });
    renderFeed();
  }
});

function renderDiagnostics(): void {
  const diags = rtcMesh.getDiagnostics();
  const lines = [
    `Room: ${currentRoom} | PoP: ${currentColo}`,
    `TURN: ${rtcMesh.isTurnEnabled() ? 'ON (Cloudflare Anycast)' : 'OFF (STUN only)'}`,
    `Peers in room: ${peers.length} (self: ${clientId.slice(0, 6)})`,
    '',
  ];
  if (diags.length === 0) {
    lines.push('No remote peer connections yet.');
  } else {
    for (const d of diags) {
      lines.push(
        `Peer ${d.peerName} (${d.peerId.slice(0, 6)}):`,
        `  conn=${d.connectionState} ice=${d.iceConnectionState} sig=${d.signalingState} dc=${d.dataChannelState}`,
        `  local ICE:  host=${d.localCandidates.host} srflx=${d.localCandidates.srflx} relay=${d.localCandidates.relay}`,
        `  remote ICE: host=${d.remoteCandidates.host} srflx=${d.remoteCandidates.srflx} relay=${d.remoteCandidates.relay}`,
        `  rx tracks:  audio=${d.hasRemoteAudio} video=${d.hasRemoteVideo}`,
      );
    }
  }
  diagOutputEl.textContent = lines.join('\n');
}

p2pStatusEl.addEventListener('click', () => {
  renderDiagnostics();
  diagDialog.showModal();
});
closeDiagBtn.addEventListener('click', () => diagDialog.close());
refreshDiagBtn.addEventListener('click', renderDiagnostics);
forceTurnBtn.addEventListener('click', () => {
  rtcMesh.setForceRelay(true);
  rtcMesh.reconnectAll(peers);
  renderDiagnostics();
  window.setTimeout(renderDiagnostics, 1500);
});

// Unlock mobile WebRTC audio playback on any user interaction.
document.addEventListener('pointerdown', () => {
  rtcMesh.unlockAudioPlayback();
}, { passive: true });

shareBtn.addEventListener('click', openShareModal);
roomPillBtn.addEventListener('click', openShareModal);
closeShareBtn.addEventListener('click', () => shareDialog.close());

copyLinkBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(getInviteUrl());
    copyLinkBtn.textContent = 'Copied!';
    window.setTimeout(() => {
      copyLinkBtn.textContent = 'Copy Invite Link';
    }, 1500);
  } catch {
    showError('Could not copy link.');
  }
});

nativeShareBtn.addEventListener('click', async () => {
  try {
    await navigator.share({
      title: `Join Relay Room ${currentRoom}`,
      text: 'Tap to talk with live AI translation:',
      url: getInviteUrl(),
    });
  } catch {
    // User cancelled share sheet.
  }
});

joinOtherBtn.addEventListener('click', () => {
  joinCodeInput.value = '';
  joinDialog.showModal();
  joinCodeInput.focus();
});

closeJoinBtn.addEventListener('click', () => joinDialog.close());

joinForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const code = joinCodeInput.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 4) {
    showError('Room code must be at least 4 characters.');
    return;
  }
  joinDialog.close();
  connectRoom(code);
});

newRoomBtn.addEventListener('click', () => {
  void createAndJoinNewRoom();
});

clearBtn.addEventListener('click', async () => {
  if (!currentRoom) {
    return;
  }
  await fetch(`/api/rooms/${encodeURIComponent(currentRoom)}/clear`, { method: 'POST' });
});

// Boot — fetch Cloudflare Anycast TURN/ICE credentials BEFORE connecting to the room
// so every RTCPeerConnection is created with TURN enabled from the start.
populateLanguageSelects();
registerPwaServiceWorker();

async function boot(): Promise<void> {
  try {
    const res = await fetch('/api/ice');
    const data = (await res.json()) as { turn?: boolean; iceServers?: RTCIceServer[] };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      rtcMesh.setIceServers(data.iceServers, Boolean(data.turn));
    }
  } catch {
    // Fall back to default STUN servers.
  }

  const urlRoom = new URL(window.location.href).searchParams.get('room');
  const normalizedUrlRoom = urlRoom ? urlRoom.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  const savedRoom = localStorage.getItem(STORAGE_ROOM) || '';

  if (normalizedUrlRoom.length >= 4) {
    connectRoom(normalizedUrlRoom);
  } else if (savedRoom.length >= 4) {
    connectRoom(savedRoom);
  } else {
    void createAndJoinNewRoom();
  }
}

void boot();
