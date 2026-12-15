export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
  prompt(): Promise<void>;
}

export type ServiceWorkerStatus =
  | 'unsupported'
  | 'registering'
  | 'ready'
  | 'update-available'
  | 'error';

export interface SwRegistrationCallbacks {
  onStatusChange?: (status: ServiceWorkerStatus, detail?: string) => void;
  onUpdateReady?: (applyUpdate: () => Promise<void>) => void;
}

export interface SwRegistrationHandle {
  applyUpdate: () => Promise<void>;
  checkForUpdates: () => Promise<void>;
}

export interface InstallStateSnapshot {
  isStandalone: boolean;
  isIos: boolean;
  isSafari: boolean;
  canNativeInstall: boolean;
}

export interface InstallStateController extends InstallStateSnapshot {
  getSnapshot: () => InstallStateSnapshot;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  dispose: () => void;
}

export function registerPwaServiceWorker(
  swUrl = '/sw.js',
  callbacks: SwRegistrationCallbacks = {},
): SwRegistrationHandle {
  let activeRegistration: ServiceWorkerRegistration | null = null;
  let reloading = false;

  const applyUpdate = async (): Promise<void> => {
    const waiting = activeRegistration?.waiting;
    if (!waiting) {
      return;
    }
    waiting.postMessage({ type: 'SKIP_WAITING' });
  };

  const checkForUpdates = async (): Promise<void> => {
    if (!activeRegistration) {
      return;
    }
    try {
      await activeRegistration.update();
    } catch {
      // Ignore transient offline update check errors.
    }
  };

  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    callbacks.onStatusChange?.('unsupported');
    return { applyUpdate, checkForUpdates };
  }

  callbacks.onStatusChange?.('registering');

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) {
      return;
    }
    reloading = true;
    window.location.reload();
  });

  const wireWaitingWorker = (registration: ServiceWorkerRegistration): void => {
    if (registration.waiting && navigator.serviceWorker.controller) {
      callbacks.onStatusChange?.('update-available');
      callbacks.onUpdateReady?.(applyUpdate);
    }
  };

  navigator.serviceWorker
    .register(swUrl, { scope: '/' })
    .then((registration) => {
      activeRegistration = registration;
      callbacks.onStatusChange?.('ready');
      wireWaitingWorker(registration);

      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) {
          return;
        }
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            callbacks.onStatusChange?.('update-available');
            callbacks.onUpdateReady?.(applyUpdate);
          }
        });
      });
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      callbacks.onStatusChange?.('error', message);
    });

  return { applyUpdate, checkForUpdates };
}

function readStandaloneFlag(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const matchStandalone =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches);
  const iosStandalone = Boolean(
    (navigator as Navigator & { standalone?: boolean }).standalone,
  );
  return matchStandalone || iosStandalone;
}

function readPlatformFlags(): { isIos: boolean; isSafari: boolean } {
  if (typeof navigator === 'undefined') {
    return { isIos: false, isSafari: false };
  }
  const ua = navigator.userAgent;
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|Chrome|Android/i.test(ua);
  return { isIos, isSafari };
}

export function detectInstallState(
  onChange?: (snapshot: InstallStateSnapshot) => void,
): InstallStateController {
  let deferredPrompt: BeforeInstallPromptEvent | null = null;
  const { isIos, isSafari } = readPlatformFlags();

  const getSnapshot = (): InstallStateSnapshot => ({
    isStandalone: readStandaloneFlag(),
    isIos,
    isSafari,
    canNativeInstall: deferredPrompt !== null && !readStandaloneFlag(),
  });

  if (typeof window === 'undefined') {
    return {
      ...getSnapshot(),
      getSnapshot,
      promptInstall: async () => 'unavailable',
      dispose: () => {},
    };
  }

  const handleBeforeInstallPrompt = (event: Event): void => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    onChange?.(getSnapshot());
  };

  const handleAppInstalled = (): void => {
    deferredPrompt = null;
    onChange?.(getSnapshot());
  };

  window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  window.addEventListener('appinstalled', handleAppInstalled);

  const mediaQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(display-mode: standalone)')
      : null;
  const handleDisplayModeChange = (): void => {
    onChange?.(getSnapshot());
  };
  mediaQuery?.addEventListener?.('change', handleDisplayModeChange);

  const promptInstall = async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) {
      return 'unavailable';
    }
    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    onChange?.(getSnapshot());
    return outcome;
  };

  const dispose = (): void => {
    window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.removeEventListener('appinstalled', handleAppInstalled);
    mediaQuery?.removeEventListener?.('change', handleDisplayModeChange);
  };

  return {
    ...getSnapshot(),
    getSnapshot,
    promptInstall,
    dispose,
  };
}

export function subscribeNetworkStatus(onChange: (online: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return () => {};
  }

  const notify = (): void => {
    onChange(navigator.onLine);
  };

  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  notify();

  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}
