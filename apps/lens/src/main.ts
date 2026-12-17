import './style.css';
import { registerPwaServiceWorker } from '@pwa-edge-host/pwa-kit';

type DecodeMode = 'parking' | 'menu' | 'ingredients' | 'general';

interface DecodedItem {
  name: string;
  note: string;
  flag?: string;
}

interface DecodeResult {
  verdict: 'yes' | 'no' | 'caution' | 'info';
  headline: string;
  summary: string;
  details: string[];
  warnings: string[];
  items: DecodedItem[];
}

interface ScanRecord {
  id: string;
  mode: DecodeMode;
  thumb: string;
  colo: string;
  location: string;
  localTime: string;
  latencyMs: number;
  result: DecodeResult;
  createdAt: string;
}

const MODE_COPY: Record<DecodeMode, { title: string; desc: string }> = {
  parking: {
    title: 'Can I park here right now?',
    desc: 'Snap a photo of any confusing multi-sign pole. Cloudflare Edge injects your exact local time & decodes it on an edge GPU in seconds.',
  },
  menu: {
    title: 'Decode any foreign menu',
    desc: 'Point at a wall menu or paper menu for instant dish translations, prices, and spice/allergen notes.',
  },
  ingredients: {
    title: 'Check ingredients instantly',
    desc: 'Toggle your dietary chips above and snap any nutrition or cosmetic label for an instant SAFE / AVOID verdict.',
  },
  general: {
    title: 'Decode the world around you',
    desc: 'Receipts, foreign transit timetables, medicine labels, or error screens — instant plain-language breakdown.',
  },
};

const STORAGE_HISTORY = 'lens.history.v1';
const STORAGE_DIET = 'lens.diet.v1';

const edgeMetaEl = document.getElementById('edge-meta') as HTMLParagraphElement;
const historyBtn = document.getElementById('history-btn') as HTMLButtonElement;
const modeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-tab'));
const ctxParking = document.getElementById('ctx-parking') as HTMLDivElement;
const ctxMenu = document.getElementById('ctx-menu') as HTMLDivElement;
const ctxIngredients = document.getElementById('ctx-ingredients') as HTMLDivElement;
const ctxGeneral = document.getElementById('ctx-general') as HTMLDivElement;
const clockLabelEl = document.getElementById('clock-label') as HTMLElement;
const menuLangSelect = document.getElementById('menu-lang') as HTMLSelectElement;
const dietChips = Array.from(document.querySelectorAll<HTMLButtonElement>('.diet-chip'));

const cameraVideo = document.getElementById('camera-video') as HTMLVideoElement;
const previewImg = document.getElementById('preview-img') as HTMLImageElement;
const placeholderEl = document.getElementById('viewfinder-placeholder') as HTMLDivElement;
const vfTitleEl = document.getElementById('vf-title') as HTMLHeadingElement;
const vfDescEl = document.getElementById('vf-desc') as HTMLParagraphElement;
const startCamBtn = document.getElementById('start-cam-btn') as HTMLButtonElement;
const scanOverlayEl = document.getElementById('scan-overlay') as HTMLDivElement;
const scanStatusEl = document.getElementById('scan-status') as HTMLSpanElement;
const errorBannerEl = document.getElementById('error-banner') as HTMLDivElement;

const resultCardEl = document.getElementById('result-card') as HTMLElement;
const verdictBannerEl = document.getElementById('verdict-banner') as HTMLDivElement;
const verdictPillEl = document.getElementById('verdict-pill') as HTMLSpanElement;
const resultHeadlineEl = document.getElementById('result-headline') as HTMLHeadingElement;
const resultSummaryEl = document.getElementById('result-summary') as HTMLParagraphElement;
const warningListEl = document.getElementById('warning-list') as HTMLUListElement;
const detailListEl = document.getElementById('detail-list') as HTMLUListElement;
const itemsGridEl = document.getElementById('items-grid') as HTMLDivElement;
const resultTelemetryEl = document.getElementById('result-telemetry') as HTMLSpanElement;
const rescanBtn = document.getElementById('rescan-btn') as HTMLButtonElement;

const fileInput = document.getElementById('file-input') as HTMLInputElement;
const uploadBtn = document.getElementById('upload-btn') as HTMLButtonElement;
const shutterBtn = document.getElementById('shutter-btn') as HTMLButtonElement;
const camToggleBtn = document.getElementById('cam-toggle-btn') as HTMLButtonElement;

const historyDialog = document.getElementById('history-dialog') as HTMLDialogElement;
const closeHistoryBtn = document.getElementById('close-history') as HTMLButtonElement;
const historyListEl = document.getElementById('history-list') as HTMLDivElement;
const clearHistoryBtn = document.getElementById('clear-history-btn') as HTMLButtonElement;

let activeMode: DecodeMode = 'parking';
let cameraStream: MediaStream | null = null;
let isBusy = false;
let selectedDiets = new Set<string>(loadSavedDiets());
let historyItems: ScanRecord[] = loadHistory();

function loadSavedDiets(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_DIET);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function loadHistory(): ScanRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_HISTORY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as ScanRecord[]) : [];
  } catch {
    return [];
  }
}

function saveHistory(): void {
  localStorage.setItem(STORAGE_HISTORY, JSON.stringify(historyItems.slice(0, 15)));
  historyBtn.textContent = `History (${historyItems.length})`;
}

function getClientClock(): { localTime: string; timezone: string } {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const localTime = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date());
  return { localTime, timezone };
}

function updateClockLabel(): void {
  const { localTime } = getClientClock();
  clockLabelEl.textContent = localTime;
}

function showError(message: string): void {
  if (!message) {
    errorBannerEl.hidden = true;
    errorBannerEl.textContent = '';
    return;
  }
  errorBannerEl.textContent = message;
  errorBannerEl.hidden = false;
}

function setMode(mode: DecodeMode): void {
  activeMode = mode;
  modeTabs.forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  });
  ctxParking.hidden = mode !== 'parking';
  ctxMenu.hidden = mode !== 'menu';
  ctxIngredients.hidden = mode !== 'ingredients';
  ctxGeneral.hidden = mode !== 'general';
  vfTitleEl.textContent = MODE_COPY[mode].title;
  vfDescEl.textContent = MODE_COPY[mode].desc;
}

function stopCamera(): void {
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
  cameraVideo.srcObject = null;
  cameraVideo.hidden = true;
}

async function startCamera(): Promise<void> {
  showError('');
  if (!navigator.mediaDevices?.getUserMedia) {
    fileInput.click();
    return;
  }
  try {
    stopCamera();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 960 },
      },
      audio: false,
    });
    cameraStream = stream;
    cameraVideo.srcObject = stream;
    cameraVideo.hidden = false;
    previewImg.hidden = true;
    placeholderEl.hidden = true;
    await cameraVideo.play();
  } catch {
    showError('Camera permission unavailable — opening photo picker instead.');
    fileInput.click();
  }
}

function compressCanvas(
  source: HTMLVideoElement | HTMLImageElement,
  maxEdge: number,
  quality: number,
): string {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  const scale = Math.min(1, maxEdge / Math.max(srcW || 1, srcH || 1));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D unavailable.');
  }
  ctx.drawImage(source, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

function renderResult(record: {
  colo: string;
  location: string;
  latencyMs: number;
  result: DecodeResult;
}): void {
  const { result } = record;
  verdictBannerEl.className = `verdict-banner ${result.verdict}`;
  verdictPillEl.textContent = result.verdict.toUpperCase();
  resultHeadlineEl.textContent = result.headline;
  resultSummaryEl.textContent = result.summary;

  warningListEl.innerHTML = '';
  for (const warn of result.warnings) {
    const li = document.createElement('li');
    li.textContent = warn;
    warningListEl.appendChild(li);
  }
  warningListEl.hidden = result.warnings.length === 0;

  detailListEl.innerHTML = '';
  for (const det of result.details) {
    const li = document.createElement('li');
    li.textContent = det;
    detailListEl.appendChild(li);
  }
  detailListEl.hidden = result.details.length === 0;

  itemsGridEl.innerHTML = '';
  for (const item of result.items) {
    const row = document.createElement('div');
    row.className = 'item-row';
    const top = document.createElement('div');
    top.className = 'item-top';

    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = item.name;
    top.appendChild(name);

    if (item.flag) {
      const flag = document.createElement('span');
      flag.className = 'item-flag';
      flag.textContent = item.flag;
      top.appendChild(flag);
    }

    const note = document.createElement('span');
    note.className = 'item-note';
    note.textContent = item.note;
    row.append(top, note);
    itemsGridEl.appendChild(row);
  }
  itemsGridEl.hidden = result.items.length === 0;

  resultTelemetryEl.textContent = `PoP ${record.colo.toUpperCase()} · ${record.location} · ${record.latencyMs}ms`;
  resultCardEl.hidden = false;
  resultCardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function decodeImageData(imageBase64: string, thumbBase64: string): Promise<void> {
  if (isBusy) {
    return;
  }
  isBusy = true;
  showError('');
  previewImg.src = imageBase64;
  previewImg.hidden = false;
  cameraVideo.hidden = true;
  placeholderEl.hidden = true;
  scanStatusEl.textContent = `Decoding ${activeMode} on nearest Cloudflare GPU…`;
  scanOverlayEl.hidden = false;

  const { localTime, timezone } = getClientClock();

  try {
    const res = await fetch('/api/decode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64,
        mode: activeMode,
        targetLang: menuLangSelect.value,
        dietaryFlags: Array.from(selectedDiets),
        clientLocalTime: localTime,
        clientTimezone: timezone,
      }),
    });

    const data = (await res.json()) as {
      ok: boolean;
      message?: string;
      colo?: string;
      location?: string;
      localTime?: string;
      latencyMs?: number;
      result?: DecodeResult;
    };

    if (!res.ok || !data.ok || !data.result) {
      showError(data.message ?? 'Vision decoder failed.');
      return;
    }

    const record: ScanRecord = {
      id: crypto.randomUUID(),
      mode: activeMode,
      thumb: thumbBase64,
      colo: data.colo ?? 'edge',
      location: data.location ?? 'Edge',
      localTime: data.localTime ?? localTime,
      latencyMs: data.latencyMs ?? 0,
      result: data.result,
      createdAt: new Date().toISOString(),
    };

    historyItems.unshift(record);
    saveHistory();
    renderResult(record);
  } catch {
    showError('Network error reaching Cloudflare Edge Vision API.');
  } finally {
    isBusy = false;
    scanOverlayEl.hidden = true;
  }
}

function handleFileSelection(file: File): void {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      try {
        const compressed = compressCanvas(img, 1024, 0.78);
        const thumb = compressCanvas(img, 160, 0.65);
        stopCamera();
        void decodeImageData(compressed, thumb);
      } catch {
        showError('Could not process selected photo.');
      }
    };
    img.src = String(reader.result ?? '');
  };
  reader.readAsDataURL(file);
}

function renderHistoryModal(): void {
  historyListEl.innerHTML = '';
  if (historyItems.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ctx-label';
    empty.textContent = 'No scans saved yet. Your last 15 scans are stored offline on this device.';
    historyListEl.appendChild(empty);
    return;
  }

  for (const item of historyItems) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'history-item';

    const img = document.createElement('img');
    img.className = 'history-thumb';
    img.src = item.thumb;
    img.alt = item.result.headline;

    const meta = document.createElement('div');
    meta.className = 'history-meta';

    const title = document.createElement('div');
    title.className = 'history-title';
    title.textContent = `[${item.result.verdict.toUpperCase()}] ${item.result.headline}`;

    const sub = document.createElement('div');
    sub.className = 'history-sub';
    sub.textContent = `${item.mode.toUpperCase()} · ${item.localTime}`;

    meta.append(title, sub);
    btn.append(img, meta);
    btn.addEventListener('click', () => {
      previewImg.src = item.thumb;
      previewImg.hidden = false;
      cameraVideo.hidden = true;
      placeholderEl.hidden = true;
      renderResult(item);
      historyDialog.close();
    });
    historyListEl.appendChild(btn);
  }
}

async function loadEdgeTelemetry(): Promise<void> {
  try {
    const res = await fetch('/api/health');
    const data = (await res.json()) as {
      ok: boolean;
      colo?: string;
      location?: string;
    };
    if (data.ok) {
      edgeMetaEl.textContent = `PoP ${(data.colo ?? 'edge').toUpperCase()} · ${data.location ?? 'Ready'}`;
    }
  } catch {
    edgeMetaEl.textContent = 'Offline — saved scans still available';
  }
}

// Event wiring
modeTabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    const mode = tab.dataset.mode as DecodeMode;
    setMode(mode);
  });
});

dietChips.forEach((chip) => {
  const diet = chip.dataset.diet ?? '';
  if (selectedDiets.has(diet)) {
    chip.classList.add('active');
  }
  chip.addEventListener('click', () => {
    if (selectedDiets.has(diet)) {
      selectedDiets.delete(diet);
      chip.classList.remove('active');
    } else {
      selectedDiets.add(diet);
      chip.classList.add('active');
    }
    localStorage.setItem(STORAGE_DIET, JSON.stringify(Array.from(selectedDiets)));
  });
});

startCamBtn.addEventListener('click', () => void startCamera());
camToggleBtn.addEventListener('click', () => {
  if (cameraStream) {
    stopCamera();
    placeholderEl.hidden = false;
    previewImg.hidden = true;
  } else {
    void startCamera();
  }
});

uploadBtn.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) {
    handleFileSelection(file);
  }
  fileInput.value = '';
});

shutterBtn.addEventListener('click', () => {
  if (cameraStream && !cameraVideo.hidden && cameraVideo.videoWidth > 0) {
    const compressed = compressCanvas(cameraVideo, 1024, 0.78);
    const thumb = compressCanvas(cameraVideo, 160, 0.65);
    if ('vibrate' in navigator) {
      navigator.vibrate(15);
    }
    void decodeImageData(compressed, thumb);
  } else {
    fileInput.click();
  }
});

rescanBtn.addEventListener('click', () => {
  resultCardEl.hidden = true;
  previewImg.hidden = true;
  void startCamera();
});

historyBtn.addEventListener('click', () => {
  renderHistoryModal();
  historyDialog.showModal();
});
closeHistoryBtn.addEventListener('click', () => historyDialog.close());
clearHistoryBtn.addEventListener('click', () => {
  historyItems = [];
  saveHistory();
  renderHistoryModal();
});

// Boot
registerPwaServiceWorker();
updateClockLabel();
window.setInterval(updateClockLabel, 30_000);
historyBtn.textContent = `History (${historyItems.length})`;
void loadEdgeTelemetry();
