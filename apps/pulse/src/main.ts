import './style.css';
import {
  detectInstallState,
  registerPwaServiceWorker,
  subscribeNetworkStatus,
  type InstallStateSnapshot,
  type ServiceWorkerStatus,
} from '@pwa-edge-host/pwa-kit';
import { fetchEdgeStatus, signNoteAtEdge } from './api.ts';
import { createNoteId, loadNotes, saveNotes, type LocalNote } from './storage.ts';

declare const __PUBLIC_ORG_NAME__: string;

type TabName = 'notes' | 'edge' | 'install';

const noteForm = document.querySelector<HTMLFormElement>('#note-form')!;
const noteInput = document.querySelector<HTMLTextAreaElement>('#note-input')!;
const charCountEl = document.querySelector<HTMLElement>('#char-count')!;
const notesListEl = document.querySelector<HTMLUListElement>('#notes-list')!;
const notesEmptyEl = document.querySelector<HTMLElement>('#notes-empty')!;
const notesCountEl = document.querySelector<HTMLElement>('#notes-count-label')!;
const notesFeedbackEl = document.querySelector<HTMLElement>('#notes-feedback')!;

const networkPillEl = document.querySelector<HTMLElement>('#network-pill')!;
const networkLabelEl = document.querySelector<HTMLElement>('#network-label')!;
const headerOrgLabelEl = document.querySelector<HTMLElement>('#header-org-label')!;
const updateBannerEl = document.querySelector<HTMLElement>('#update-banner')!;
const applyUpdateBtn = document.querySelector<HTMLButtonElement>('#apply-update-btn')!;

const pingEdgeBtn = document.querySelector<HTMLButtonElement>('#ping-edge-btn')!;
const edgeLatencyEl = document.querySelector<HTMLElement>('#edge-latency-label')!;
const edgeStatusEl = document.querySelector<HTMLElement>('#edge-status-value')!;
const edgeEnvEl = document.querySelector<HTMLElement>('#edge-env-value')!;
const edgeColoEl = document.querySelector<HTMLElement>('#edge-colo-value')!;
const edgeOrgEl = document.querySelector<HTMLElement>('#edge-org-value')!;
const edgeSecretEl = document.querySelector<HTMLElement>('#edge-secret-value')!;
const edgeTimestampEl = document.querySelector<HTMLElement>('#edge-timestamp-value')!;

const nativeInstallBoxEl = document.querySelector<HTMLElement>('#native-install-box')!;
const installAppBtn = document.querySelector<HTMLButtonElement>('#install-app-btn')!;
const installModeEl = document.querySelector<HTMLElement>('#install-mode-value')!;
const swStatusEl = document.querySelector<HTMLElement>('#sw-status-value')!;
const installNetworkEl = document.querySelector<HTMLElement>('#install-network-value')!;
const checkUpdateBtn = document.querySelector<HTMLButtonElement>('#check-update-btn')!;
const updateCheckLabelEl = document.querySelector<HTMLElement>('#update-check-label')!;

const tabButtons: Record<TabName, HTMLButtonElement> = {
  notes: document.querySelector<HTMLButtonElement>('#tab-notes')!,
  edge: document.querySelector<HTMLButtonElement>('#tab-edge')!,
  install: document.querySelector<HTMLButtonElement>('#tab-install')!,
};

const tabPanels: Record<TabName, HTMLElement> = {
  notes: document.querySelector<HTMLElement>('#panel-notes')!,
  edge: document.querySelector<HTMLElement>('#panel-edge')!,
  install: document.querySelector<HTMLElement>('#panel-install')!,
};

let notes: LocalNote[] = loadNotes();
let pendingStampId: string | null = null;
let feedbackTimer: number | undefined;

if (typeof __PUBLIC_ORG_NAME__ === 'string' && __PUBLIC_ORG_NAME__.trim().length > 0) {
  headerOrgLabelEl.textContent = __PUBLIC_ORG_NAME__.trim();
}

function showFeedback(message: string, tone: 'warn' | 'ok' = 'warn'): void {
  if (feedbackTimer !== undefined) {
    window.clearTimeout(feedbackTimer);
  }
  notesFeedbackEl.textContent = message;
  notesFeedbackEl.dataset.tone = tone;
  notesFeedbackEl.hidden = false;
  feedbackTimer = window.setTimeout(() => {
    notesFeedbackEl.hidden = true;
  }, 5000);
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderNotes(): void {
  const count = notes.length;
  notesCountEl.textContent = `${count} ${count === 1 ? 'note' : 'notes'}`;
  notesEmptyEl.hidden = count > 0;
  notesListEl.innerHTML = '';

  for (const note of notes) {
    const item = document.createElement('li');
    item.className = 'note-item';

    const body = document.createElement('p');
    body.className = 'note-body';
    body.textContent = note.text;
    item.appendChild(body);

    const meta = document.createElement('div');
    meta.className = 'note-meta';

    const leftMeta = document.createElement('span');
    if (note.stamp) {
      leftMeta.className = 'note-stamp';
      leftMeta.textContent = `Verified @ ${note.stamp.colo} · ${note.stamp.signature.slice(0, 10)}`;
    } else {
      leftMeta.textContent = `Saved locally · ${formatTimestamp(note.createdAt)}`;
    }
    meta.appendChild(leftMeta);

    const actions = document.createElement('div');
    actions.className = 'note-actions';

    const stampBtn = document.createElement('button');
    stampBtn.type = 'button';
    stampBtn.className = 'btn btn-compact';
    stampBtn.id = `stamp-note-${note.id}`;
    stampBtn.disabled = pendingStampId === note.id;
    stampBtn.textContent =
      pendingStampId === note.id
        ? 'Stamping...'
        : note.stamp
          ? 'Re-stamp'
          : 'Stamp at Edge';
    stampBtn.addEventListener('click', () => {
      void handleStampNote(note.id);
    });
    actions.appendChild(stampBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn-text';
    deleteBtn.id = `delete-note-${note.id}`;
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', () => {
      notes = notes.filter((n) => n.id !== note.id);
      saveNotes(notes);
      renderNotes();
    });
    actions.appendChild(deleteBtn);

    meta.appendChild(actions);
    item.appendChild(meta);
    notesListEl.appendChild(item);
  }
}

async function handleStampNote(noteId: string): Promise<void> {
  const note = notes.find((n) => n.id === noteId);
  if (!note) {
    return;
  }

  pendingStampId = noteId;
  renderNotes();

  try {
    const result = await signNoteAtEdge(note.id, note.text);
    if (result.ok) {
      note.stamp = {
        signedAt: result.signedAt,
        colo: result.colo,
        signature: result.signature,
      };
      saveNotes(notes);
      showFeedback(`Stamped at edge (${result.colo})`, 'ok');
    } else {
      showFeedback(
        result.message ?? result.error ?? 'Could not stamp note at edge.',
        'warn',
      );
    }
  } catch {
    showFeedback('Offline — note remains safely saved locally.', 'warn');
  } finally {
    pendingStampId = null;
    renderNotes();
  }
}

noteInput.addEventListener('input', () => {
  charCountEl.textContent = `${noteInput.value.length} / 2000`;
});

noteForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const trimmed = noteInput.value.trim();
  if (trimmed.length === 0) {
    return;
  }

  const nextNote: LocalNote = {
    id: createNoteId(),
    text: trimmed,
    createdAt: new Date().toISOString(),
  };

  notes = [nextNote, ...notes];
  saveNotes(notes);
  noteInput.value = '';
  charCountEl.textContent = '0 / 2000';
  renderNotes();
});

function switchTab(target: TabName): void {
  (Object.keys(tabButtons) as TabName[]).forEach((name) => {
    const active = name === target;
    tabButtons[name].classList.toggle('is-active', active);
    tabButtons[name].setAttribute('aria-selected', active ? 'true' : 'false');
    tabPanels[name].hidden = !active;
  });

  if (target === 'edge') {
    void refreshEdgeStatus();
  }
}

(Object.keys(tabButtons) as TabName[]).forEach((name) => {
  tabButtons[name].addEventListener('click', () => switchTab(name));
});

async function refreshEdgeStatus(): Promise<void> {
  pingEdgeBtn.disabled = true;
  edgeStatusEl.textContent = 'Connecting...';
  try {
    const { health, config, latencyMs } = await fetchEdgeStatus();
    edgeLatencyEl.textContent = `${latencyMs} ms`;
    edgeStatusEl.textContent = health.ok ? '200 OK (Workers Edge)' : 'Degraded';
    edgeEnvEl.textContent = config.env;
    edgeColoEl.textContent = health.colo;
    edgeOrgEl.textContent = config.org;
    edgeSecretEl.textContent = config.signingConfigured
      ? 'Configured (HMAC active)'
      : 'Not set (add APP_SIGNING_SECRET)';
    edgeTimestampEl.textContent = new Date(health.timestamp).toLocaleTimeString();
    if (config.org) {
      headerOrgLabelEl.textContent = `${config.org} · ${config.env}`;
    }
  } catch {
    edgeLatencyEl.textContent = 'offline';
    edgeStatusEl.textContent = 'Offline or unreachable';
  } finally {
    pingEdgeBtn.disabled = false;
  }
}

pingEdgeBtn.addEventListener('click', () => {
  void refreshEdgeStatus();
});

function renderInstallState(snapshot: InstallStateSnapshot): void {
  installModeEl.textContent = snapshot.isStandalone
    ? 'Standalone Home-Screen App'
    : 'Mobile / Desktop Browser Tab';
  nativeInstallBoxEl.hidden = !snapshot.canNativeInstall;
}

const installController = detectInstallState(renderInstallState);
renderInstallState(installController.getSnapshot());

installAppBtn.addEventListener('click', async () => {
  await installController.promptInstall();
});

function renderSwStatus(status: ServiceWorkerStatus, detail?: string): void {
  switch (status) {
    case 'unsupported':
      swStatusEl.textContent = 'Not supported in this browser';
      break;
    case 'registering':
      swStatusEl.textContent = 'Registering...';
      break;
    case 'ready':
      swStatusEl.textContent = 'Active & Offline Ready';
      break;
    case 'update-available':
      swStatusEl.textContent = 'Update Ready (Reload above)';
      updateBannerEl.hidden = false;
      break;
    case 'error':
      swStatusEl.textContent = detail ? `Error: ${detail}` : 'Registration error';
      break;
  }
}

const swHandle = registerPwaServiceWorker('/sw.js', {
  onStatusChange: renderSwStatus,
  onUpdateReady: () => {
    updateBannerEl.hidden = false;
  },
});

applyUpdateBtn.addEventListener('click', () => {
  void swHandle.applyUpdate();
});

checkUpdateBtn.addEventListener('click', async () => {
  updateCheckLabelEl.textContent = 'Checking...';
  await swHandle.checkForUpdates();
  updateCheckLabelEl.textContent = `Checked ${new Date().toLocaleTimeString()}`;
});

subscribeNetworkStatus((online) => {
  networkPillEl.dataset.online = online ? 'true' : 'false';
  networkLabelEl.textContent = online ? 'Online' : 'Offline';
  installNetworkEl.textContent = online ? 'Online' : 'Offline (cached shell active)';
});

renderNotes();
void refreshEdgeStatus();
