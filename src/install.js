/**
 * Lonter Install & Offline Controller (`src/install.js`)
 *
 * Framework-agnostic PWA registration, cross-platform install UI controller,
 * service worker upgrade manager, and deck offline-cache API.
 *
 * Subpath-safe: resolves all URLs relative to document.baseURI / scope so the
 * app works at domain root, GitHub Pages project subpaths (/repo/), or any
 * arbitrary subpath.
 *
 * First-load safe: `downloadDeck` verifies and persists validated JSON responses
 * directly into `lonter-decks-v1` even when invoked before the Service Worker
 * takes control of the initial page load.
 */

export const DECK_CACHE_NAME = 'lonter-decks-v1';
export const SHELL_CACHE_PREFIX = 'lonter-shell-';

/**
 * Resolve the canonical app base URL (always ending with '/').
 */
function resolveBaseUrl(explicitBaseUrl) {
  if (explicitBaseUrl) {
    const u = new URL(
      explicitBaseUrl,
      typeof window !== 'undefined' ? window.location.href : 'http://localhost/'
    );
    return u.href.endsWith('/') ? u.href : `${u.href}/`;
  }
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL('./', document.baseURI).href;
  }
  if (typeof window !== 'undefined' && window.location) {
    return new URL('./', window.location.href).href;
  }
  return 'http://localhost/';
}

/**
 * Normalize a deck code (e.g. 'es') or path (e.g. './decks/es.json') to a
 * canonical absolute URL without query/hash.
 */
export function resolveDeckUrl(codeOrUrl, baseUrl) {
  const base = resolveBaseUrl(baseUrl);
  if (typeof codeOrUrl !== 'string' || !codeOrUrl.trim()) {
    throw new Error('resolveDeckUrl: expected a non-empty deck code or URL');
  }
  const trimmed = codeOrUrl.trim();
  const isPathLike =
    trimmed.includes('/') ||
    trimmed.endsWith('.json') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://');
  const target = isPathLike ? trimmed : `./decks/${encodeURIComponent(trimmed)}.json`;
  const resolved = new URL(target, base);
  return `${resolved.origin}${resolved.pathname}`;
}

/**
 * Extract deck code from a deck URL (returns null for catalog.json, manifest.json, or non-deck URLs).
 */
export function extractDeckCode(url) {
  try {
    const parsed = new URL(url, 'http://localhost/');
    const match = parsed.pathname.match(/\/decks\/([^/]+)\.json$/i);
    if (!match) return null;
    const code = decodeURIComponent(match[1]);
    const lower = code.toLowerCase();
    return lower === 'catalog' || lower === 'manifest' ? null : code;
  } catch {
    return null;
  }
}

/**
 * Detect whether the app is currently running in an installed / standalone display mode.
 */
function detectStandalone() {
  if (typeof window === 'undefined') return false;
  if (window.navigator && window.navigator.standalone === true) return true;
  if (typeof window.matchMedia === 'function') {
    const modes = ['standalone', 'minimal-ui', 'window-controls-overlay', 'fullscreen'];
    for (const mode of modes) {
      try {
        if (window.matchMedia(`(display-mode: ${mode})`).matches) return true;
      } catch {
        // Ignore unsupported media queries
      }
    }
  }
  return false;
}

/**
 * Detect iOS / iPadOS (including iPadOS 13+ desktop UA) and Safari vs other iOS browsers.
 */
function detectPlatform() {
  if (typeof navigator === 'undefined') {
    return { isIOS: false, isIOSSafari: false, isIOSOtherBrowser: false };
  }
  const ua = navigator.userAgent || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;
  const isIPhoneIPod = /iPhone|iPod/i.test(ua);
  const isIPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  const isIOS = isIPhoneIPod || isIPad;

  if (!isIOS) {
    return { isIOS: false, isIOSSafari: false, isIOSOtherBrowser: false };
  }

  const isOtherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser|DuckDuckGo|GSA/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !isOtherBrowser;

  return {
    isIOS: true,
    isIOSSafari: isSafari,
    isIOSOtherBrowser: !isSafari,
  };
}

/**
 * Check if a fetch Response is safe to cache (strictly non-opaque, HTTP 200 OK, non-HTML).
 */
function isCacheableJsonResponse(response) {
  if (!response) return false;
  if (
    response.type === 'opaque' ||
    response.type === 'opaqueredirect' ||
    response.type === 'error'
  ) {
    return false;
  }
  if (!response.ok || response.status !== 200) return false;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) return false;
  return true;
}

/**
 * Strip redirected flag before putting into Cache Storage so WebKit/Safari
 * never rejects serving the cached response.
 */
async function normalizeForCache(response) {
  if (!response.redirected) return response;
  const body = await response.clone().arrayBuffer();
  const headers = new Headers(response.headers);
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Flexibly extract deck identifiers/URLs from common catalog.json schemas.
 * Supports:
 * - ['es', 'fr']
 * - [{ code: 'es' }, { id: 'fr' }, { file: './decks/de.json' }, { url: '...' }, { path: '...' }]
 * - { decks: [...] } or { languages: [...] } or { items: [...] }
 */
export function parseCatalogDecks(catalogData, baseUrl) {
  const list = Array.isArray(catalogData)
    ? catalogData
    : Array.isArray(catalogData?.decks)
      ? catalogData.decks
      : Array.isArray(catalogData?.languages)
        ? catalogData.languages
        : Array.isArray(catalogData?.items)
          ? catalogData.items
          : [];

  const urls = [];
  for (const entry of list) {
    if (typeof entry === 'string' && entry.trim()) {
      urls.push(resolveDeckUrl(entry, baseUrl));
    } else if (entry && typeof entry === 'object') {
      const candidate =
        entry.url || entry.path || entry.file || entry.href || entry.code || entry.id || entry.slug;
      if (typeof candidate === 'string' && candidate.trim()) {
        urls.push(resolveDeckUrl(candidate, baseUrl));
      }
    }
  }
  return Array.from(new Set(urls));
}

/**
 * Send a request/response message to a ServiceWorker via MessageChannel.
 */
function postMessageWithReply(worker, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    if (!worker || typeof worker.postMessage !== 'function') {
      reject(new Error('Service worker unavailable'));
      return;
    }
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.onmessage = null;
      reject(new Error(`Service worker message "${payload?.type}" timed out`));
    }, timeoutMs);

    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data);
    };

    try {
      worker.postMessage(payload, [channel.port2]);
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

/**
 * Create a Lonter install & offline controller.
 *
 * @param {object} [options]
 * @param {string} [options.baseUrl] - Explicit app base URL (defaults to document.baseURI)
 * @param {string} [options.swUrl] - Relative or absolute service worker URL (default './sw.js')
 * @param {boolean} [options.allowInDev] - Allow SW registration during Vite dev (default false)
 * @param {boolean} [options.autoReloadOnUpdate] - Automatically reload after applyUpdate() (default true)
 */
export function createInstallController(options = {}) {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const swUrl = new URL(options.swUrl || './sw.js', baseUrl).href;
  const swScope = new URL('./', baseUrl).href;
  const allowInDev = Boolean(options.allowInDev);
  const autoReloadOnUpdate = options.autoReloadOnUpdate !== false;

  const isDevEnv = Boolean(
    typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.DEV
  );

  const swSupported =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    (window.isSecureContext ||
      window.location?.hostname === 'localhost' ||
      window.location?.hostname === '127.0.0.1');

  const cacheSupported = typeof caches !== 'undefined';
  const platform = detectPlatform();

  let initialized = false;
  let registration = null;
  let deferredInstallPrompt = null;
  let isApplyingUpdate = false;
  let reloadTriggered = false;
  const listeners = new Set();
  const cleanupFns = [];
  const inFlightDownloads = new Map();

  let state = computeDerivedState({
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
    isInstalled: detectStandalone(),
    isStandalone: detectStandalone(),
    canPromptInstall: false,
    swSupported,
    swState: swSupported ? 'idle' : 'unsupported',
    isControlled: Boolean(swSupported && navigator.serviceWorker.controller),
    shellReady: false,
    updateAvailable: false,
    buildId: null,
    catalogCached: false,
    cachedDecks: [],
    cachedDeckUrls: [],
    cachedDeckCount: 0,
    downloading: false,
    downloadProgress: null,
    lastError: null,
  });

  function computeDerivedState(draft) {
    let installMethod = 'manual';
    let installInstructions =
      'Use your browser menu to install Lonter or add it to your home screen.';

    if (draft.isInstalled || draft.isStandalone) {
      installMethod = 'installed';
      installInstructions = 'Lonter is installed on this device.';
    } else if (draft.canPromptInstall) {
      installMethod = 'prompt';
      installInstructions = 'Tap Install to add Lonter to your home screen or desktop.';
    } else if (platform.isIOSSafari) {
      installMethod = 'ios-safari';
      installInstructions =
        'Tap the Share button in Safari, then choose "Add to Home Screen".';
    } else if (platform.isIOSOtherBrowser) {
      installMethod = 'ios-browser';
      installInstructions =
        'Tap Share and choose "Add to Home Screen", or open Lonter in Safari to install.';
    } else if (!draft.swSupported) {
      installMethod = 'unsupported';
      installInstructions =
        'Offline install requires HTTPS or a supported modern browser.';
    }

    return Object.freeze({
      ...draft,
      installMethod,
      needsManualInstallGuide:
        !draft.isInstalled &&
        !draft.canPromptInstall &&
        (platform.isIOSSafari || platform.isIOSOtherBrowser),
      installInstructions,
      cachedDecks: Object.freeze([...draft.cachedDecks]),
      cachedDeckUrls: Object.freeze([...draft.cachedDeckUrls]),
      cachedDeckCount: draft.cachedDecks.length,
    });
  }

  function setState(patch) {
    state = computeDerivedState({ ...state, ...patch });
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (err) {
        console.error('[lonter-install] subscriber error:', err);
      }
    }
    return state;
  }

  function getState() {
    return state;
  }

  function subscribe(listener, { immediate = true } = {}) {
    if (typeof listener !== 'function') {
      throw new TypeError('subscribe: listener must be a function');
    }
    listeners.add(listener);
    if (immediate) {
      listener(state);
    }
    return () => {
      listeners.delete(listener);
    };
  }

  /**
   * Best-effort request for persistent storage (reduces eviction risk on mobile).
   */
  async function requestPersistentStorage() {
    try {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        const persisted = await navigator.storage.persisted?.();
        if (!persisted) {
          return await navigator.storage.persist();
        }
        return true;
      }
    } catch {
      // Ignore permission/browser errors
    }
    return false;
  }

  /**
   * Inspect Cache Storage directly (works even before SW controller attaches)
   * and merge with active SW status when available.
   */
  async function refreshOfflineStatus() {
    let shellReady = false;
    let catalogCached = false;
    let buildId = state.buildId;
    const deckUrlSet = new Set();
    const deckCodeSet = new Set();

    // 1. Try querying controlling/active SW for authoritative buildId + status
    const activeWorker =
      (swSupported && navigator.serviceWorker.controller) || registration?.active || null;
    if (activeWorker) {
      try {
        const reply = await postMessageWithReply(
          activeWorker,
          { type: 'GET_OFFLINE_STATUS' },
          2000
        );
        if (reply && reply.ok && reply.status) {
          shellReady = Boolean(reply.status.shellReady);
          catalogCached = Boolean(reply.status.catalogCached);
          buildId = reply.status.buildId || buildId;
          for (const url of reply.status.cachedDeckUrls || []) {
            deckUrlSet.add(url);
            const code = extractDeckCode(url);
            if (code) deckCodeSet.add(code);
          }
        }
      } catch {
        // Fallback to direct Cache Storage inspection below
      }
    }

    // 2. Always cross-check Cache Storage directly (handles first-load & SW-free reads)
    if (cacheSupported) {
      try {
        const cacheNames = await caches.keys();
        const indexUrl = new URL('./index.html', baseUrl).href;
        const rootUrl = new URL('./', baseUrl).href;
        const catalogCandidates = [
          new URL('./decks/catalog.json', baseUrl).href,
          new URL('./catalog.json', baseUrl).href,
        ];

        if (!shellReady || !catalogCached) {
          for (const name of cacheNames) {
            if (!name.startsWith(SHELL_CACHE_PREFIX)) continue;
            const cache = await caches.open(name);
            if (!shellReady) {
              if ((await cache.match(indexUrl)) || (await cache.match(rootUrl))) {
                shellReady = true;
                if (!buildId) {
                  buildId = name.slice(SHELL_CACHE_PREFIX.length);
                }
              }
            }
            if (!catalogCached) {
              for (const catUrl of catalogCandidates) {
                if (await cache.match(catUrl)) {
                  catalogCached = true;
                  break;
                }
              }
            }
          }
        }

        if (cacheNames.includes(DECK_CACHE_NAME)) {
          const deckCache = await caches.open(DECK_CACHE_NAME);
          const keys = await deckCache.keys();
          for (const req of keys) {
            const code = extractDeckCode(req.url);
            if (code) {
              deckUrlSet.add(req.url);
              deckCodeSet.add(code);
            }
          }
        }
      } catch (err) {
        setState({ lastError: String(err?.message || err) });
      }
    }

    const cachedDecks = Array.from(deckCodeSet).sort();
    const cachedDeckUrls = Array.from(deckUrlSet).sort();

    return setState({
      isControlled: Boolean(swSupported && navigator.serviceWorker.controller),
      shellReady,
      catalogCached,
      buildId,
      cachedDecks,
      cachedDeckUrls,
    });
  }

  function trackRegistration(reg) {
    registration = reg;

    const updateFromReg = () => {
      const hasController = Boolean(navigator.serviceWorker.controller);
      if (reg.waiting && hasController) {
        setState({ swState: 'waiting', updateAvailable: true, isControlled: true });
      } else if (reg.installing) {
        setState({ swState: 'installing', isControlled: hasController });
      } else if (reg.active) {
        setState({
          swState: hasController ? 'controlled' : 'active',
          isControlled: hasController,
        });
      }
    };

    const watchWorker = (worker) => {
      if (!worker) return;
      const onStateChange = () => {
        if (worker.state === 'installed') {
          if (navigator.serviceWorker.controller) {
            setState({ swState: 'waiting', updateAvailable: true });
          } else {
            setState({ swState: 'installing' });
          }
        } else if (worker.state === 'activated') {
          setState({
            swState: navigator.serviceWorker.controller ? 'controlled' : 'active',
            isControlled: Boolean(navigator.serviceWorker.controller),
          });
          refreshOfflineStatus();
        }
      };
      worker.addEventListener('statechange', onStateChange);
      cleanupFns.push(() => worker.removeEventListener('statechange', onStateChange));
    };

    const onUpdateFound = () => {
      if (reg.installing) {
        setState({ swState: 'installing' });
        watchWorker(reg.installing);
      }
    };

    reg.addEventListener('updatefound', onUpdateFound);
    cleanupFns.push(() => reg.removeEventListener('updatefound', onUpdateFound));

    if (reg.installing) watchWorker(reg.installing);
    updateFromReg();
  }

  /**
   * Initialize listeners and register the service worker. Safe to call multiple times.
   */
  async function init() {
    if (initialized) return state;
    initialized = true;

    if (typeof window !== 'undefined') {
      const onOnline = () => setState({ isOnline: true });
      const onOffline = () => setState({ isOnline: false });
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      cleanupFns.push(() => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      });

      const onBeforeInstallPrompt = (event) => {
        event.preventDefault();
        deferredInstallPrompt = event;
        setState({ canPromptInstall: true });
      };
      window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      cleanupFns.push(() =>
        window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      );

      const onAppInstalled = () => {
        deferredInstallPrompt = null;
        setState({ isInstalled: true, canPromptInstall: false });
        requestPersistentStorage();
      };
      window.addEventListener('appinstalled', onAppInstalled);
      cleanupFns.push(() => window.removeEventListener('appinstalled', onAppInstalled));

      if (typeof window.matchMedia === 'function') {
        const mql = window.matchMedia('(display-mode: standalone)');
        const onDisplayModeChange = () => {
          const standalone = detectStandalone();
          setState({
            isStandalone: standalone,
            isInstalled: standalone || state.isInstalled,
            canPromptInstall: standalone ? false : state.canPromptInstall,
          });
        };
        if (typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', onDisplayModeChange);
          cleanupFns.push(() => mql.removeEventListener('change', onDisplayModeChange));
        }
      }
    }

    if (swSupported) {
      const onControllerChange = () => {
        const nowControlled = Boolean(navigator.serviceWorker.controller);
        setState({
          isControlled: nowControlled,
          swState: nowControlled ? 'controlled' : state.swState,
          updateAvailable: isApplyingUpdate ? false : state.updateAvailable,
        });

        if (isApplyingUpdate && autoReloadOnUpdate && !reloadTriggered) {
          reloadTriggered = true;
          isApplyingUpdate = false;
          window.location.reload();
          return;
        }

        refreshOfflineStatus();
      };

      const onSwMessage = (event) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'LONTER_DECK_CACHED') {
          const code = msg.code || extractDeckCode(msg.url);
          if (code && !state.cachedDecks.includes(code)) {
            setState({
              cachedDecks: [...state.cachedDecks, code].sort(),
              cachedDeckUrls: Array.from(new Set([...state.cachedDeckUrls, msg.url])).sort(),
            });
          } else {
            refreshOfflineStatus();
          }
        } else if (msg.type === 'LONTER_SW_ACTIVATED' && msg.status) {
          setState({
            isControlled: Boolean(navigator.serviceWorker.controller),
            shellReady: Boolean(msg.status.shellReady),
            catalogCached: Boolean(msg.status.catalogCached),
            buildId: msg.status.buildId || state.buildId,
            cachedDecks: msg.status.cachedDecks || state.cachedDecks,
            cachedDeckUrls: msg.status.cachedDeckUrls || state.cachedDeckUrls,
          });
        }
      };

      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      navigator.serviceWorker.addEventListener('message', onSwMessage);
      cleanupFns.push(() => {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      });

      if (!isDevEnv || allowInDev) {
        setState({ swState: 'registering', lastError: null });
        try {
          const reg = await navigator.serviceWorker.register(swUrl, {
            scope: swScope,
            updateViaCache: 'none',
          });
          trackRegistration(reg);

          if (typeof document !== 'undefined') {
            const onVisibilityChange = () => {
              if (document.visibilityState === 'visible' && navigator.onLine) {
                reg.update().catch(() => {});
              }
            };
            document.addEventListener('visibilitychange', onVisibilityChange);
            cleanupFns.push(() =>
              document.removeEventListener('visibilitychange', onVisibilityChange)
            );
          }
        } catch (err) {
          setState({
            swState: 'error',
            lastError: String(err?.message || err),
          });
        }
      }
    }

    await refreshOfflineStatus();
    return state;
  }

  /**
   * Wait until the Service Worker controls the page (important for first-load flows).
   * Resolves `true` if controlled, or `false` if unsupported / timed out.
   */
  async function waitForControl(timeoutMs = 5000) {
    if (!swSupported) return false;
    if (navigator.serviceWorker.controller) return true;

    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', onChange);
        resolve(val);
      };

      const onChange = () => {
        if (navigator.serviceWorker.controller) {
          done(true);
        }
      };

      const timer = setTimeout(() => {
        done(Boolean(navigator.serviceWorker.controller));
      }, timeoutMs);

      navigator.serviceWorker.addEventListener('controllerchange', onChange);
      navigator.serviceWorker.ready
        .then(() => {
          if (navigator.serviceWorker.controller) done(true);
        })
        .catch(() => {});
    });
  }

  /**
   * Trigger the native install prompt (Chromium/Edge/Android) and return rich metadata.
   */
  async function triggerInstallPrompt() {
    if (state.isInstalled) {
      return { handled: false, outcome: 'already-installed', instructions: state.installInstructions };
    }
    if (!deferredInstallPrompt) {
      return {
        handled: false,
        outcome: 'unavailable',
        installMethod: state.installMethod,
        instructions: state.installInstructions,
      };
    }

    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    setState({ canPromptInstall: false });

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      const outcome = choice?.outcome === 'accepted' ? 'accepted' : 'dismissed';
      if (outcome === 'accepted') {
        requestPersistentStorage();
      }
      return { handled: true, outcome, instructions: state.installInstructions };
    } catch (err) {
      setState({ lastError: String(err?.message || err) });
      return { handled: false, outcome: 'error', error: err, instructions: state.installInstructions };
    }
  }

  /**
   * Trigger native browser install prompt when available.
   * Returns `true` if a native browser prompt was shown/handled, or `false`
   * when the caller should display manual cross-platform install instructions
   * (e.g. iOS/iPadOS Safari, Firefox, or desktop browsers without prompt).
   */
  async function promptInstall() {
    const result = await triggerInstallPrompt();
    return Boolean(result.handled);
  }

  /**
   * Manually check the server for a new Service Worker build.
   */
  async function checkForUpdate() {
    if (!registration) return false;
    try {
      await registration.update();
      return Boolean(registration.waiting || registration.installing);
    } catch {
      return false;
    }
  }

  /**
   * Activate a waiting Service Worker update cleanly.
   * Existing downloaded decks in `lonter-decks-v1` are preserved automatically.
   */
  async function applyUpdate() {
    const waiting = registration?.waiting;
    if (!waiting) return false;
    isApplyingUpdate = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return true;
  }

  /**
   * Check whether a specific deck (code or URL) is currently cached for offline use.
   */
  async function isDeckCached(codeOrUrl) {
    const canonicalUrl = resolveDeckUrl(codeOrUrl, baseUrl);
    if (!cacheSupported) return false;
    try {
      const cache = await caches.open(DECK_CACHE_NAME);
      const match = await cache.match(canonicalUrl);
      return Boolean(match);
    } catch {
      return false;
    }
  }

  /**
   * Download a single deck and verify it is durably stored in `lonter-decks-v1`.
   * Works both when SW is controlling the page AND during first-load before
   * SW control attaches (writes directly to Cache Storage and verifies match).
   */
  async function downloadDeck(codeOrUrl, { forceRefresh = false } = {}) {
    const canonicalUrl = resolveDeckUrl(codeOrUrl, baseUrl);
    const code = extractDeckCode(canonicalUrl);

    if (!forceRefresh && (await isDeckCached(canonicalUrl))) {
      if (code && !state.cachedDecks.includes(code)) {
        setState({
          cachedDecks: [...state.cachedDecks, code].sort(),
          cachedDeckUrls: Array.from(new Set([...state.cachedDeckUrls, canonicalUrl])).sort(),
        });
      }
      return { code, url: canonicalUrl, cached: true, fromCache: true };
    }

    const inflightKey = `${forceRefresh ? 'refresh:' : ''}${canonicalUrl}`;
    if (inFlightDownloads.has(inflightKey)) {
      return inFlightDownloads.get(inflightKey);
    }

    const task = (async () => {
      const headers = forceRefresh ? { 'x-lonter-refresh': '1' } : undefined;
      const response = await fetch(canonicalUrl, {
        // Use 'default' on normal first-load saves so a deck already fetched by the page
        // can reuse the browser's fresh HTTP response without redundant network transfer.
        cache: forceRefresh ? 'reload' : 'default',
        credentials: 'same-origin',
        headers,
      });

      if (!isCacheableJsonResponse(response)) {
        throw new Error(
          `Failed to download deck "${code || canonicalUrl}": HTTP ${response.status} (${response.type})`
        );
      }

      // Clone BEFORE reading JSON so we can both validate JSON and store the exact response
      const clonedForCache = response.clone();
      const parsed = await response.json();
      if (!parsed || (Array.isArray(parsed) && parsed.length === 0)) {
        throw new Error(`Invalid or empty deck payload for "${code || canonicalUrl}"`);
      }

      if (cacheSupported) {
        const deckCache = await caches.open(DECK_CACHE_NAME);
        // Ensure persisted in lonter-decks-v1 even if SW was not yet controlling on first load
        const existing = forceRefresh ? null : await deckCache.match(canonicalUrl);
        if (!existing) {
          const cleanResponse = await normalizeForCache(clonedForCache);
          await deckCache.put(canonicalUrl, cleanResponse);
        }
        // Explicit completion verification
        const verified = await deckCache.match(canonicalUrl);
        if (!verified) {
          throw new Error(`Cache verification failed for deck "${code || canonicalUrl}"`);
        }
      }

      if (code && !state.cachedDecks.includes(code)) {
        setState({
          cachedDecks: [...state.cachedDecks, code].sort(),
          cachedDeckUrls: Array.from(new Set([...state.cachedDeckUrls, canonicalUrl])).sort(),
        });
      }

      return { code, url: canonicalUrl, cached: true, fromCache: false };
    })();

    inFlightDownloads.set(inflightKey, task);
    try {
      return await task;
    } finally {
      inFlightDownloads.delete(inflightKey);
    }
  }

  /**
   * Download multiple decks with bounded concurrency and explicit completion verification.
   */
  async function downloadDecks(
    items,
    { concurrency = 4, forceRefresh = false, onProgress = null } = {}
  ) {
    const resolvedUrls = Array.from(
      new Set((items || []).map((item) => resolveDeckUrl(item, baseUrl)))
    );
    const total = resolvedUrls.length;

    if (total === 0) {
      return {
        total: 0,
        downloaded: 0,
        skipped: 0,
        failed: [],
        cachedDecks: state.cachedDecks,
        complete: true,
      };
    }

    requestPersistentStorage();

    let completed = 0;
    let downloaded = 0;
    let skipped = 0;
    const failed = [];
    let cursor = 0;

    setState({
      downloading: true,
      downloadProgress: { completed: 0, total, current: null },
      lastError: null,
    });

    const report = (current) => {
      const progress = {
        completed,
        total,
        current,
        downloaded,
        skipped,
        failedCount: failed.length,
      };
      setState({ downloadProgress: progress });
      if (typeof onProgress === 'function') {
        try {
          onProgress(progress);
        } catch {
          // Ignore UI callback errors
        }
      }
    };

    const workerCount = Math.max(1, Math.min(concurrency, total));
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < resolvedUrls.length) {
        const index = cursor++;
        const url = resolvedUrls[index];
        const code = extractDeckCode(url) || url;
        try {
          const result = await downloadDeck(url, { forceRefresh });
          if (result.fromCache) {
            skipped += 1;
          } else {
            downloaded += 1;
          }
        } catch (err) {
          failed.push({
            code,
            url,
            error: String(err?.message || err),
          });
        } finally {
          completed += 1;
          report(code);
        }
      }
    });

    await Promise.all(workers);
    await refreshOfflineStatus();

    setState({
      downloading: false,
      downloadProgress: null,
      lastError: failed.length > 0 ? `${failed.length} deck(s) failed to download` : null,
    });

    return {
      total,
      downloaded,
      skipped,
      failed,
      cachedDecks: state.cachedDecks,
      complete: failed.length === 0,
    };
  }

  /**
   * Fetch catalog.json (trying `./decks/catalog.json` then `./catalog.json`)
   * and download all listed decks for full offline availability.
   */
  async function downloadAllDecks({
    catalogUrl = null,
    codes = null,
    concurrency = 4,
    forceRefresh = false,
    onProgress = null,
  } = {}) {
    if (Array.isArray(codes) && codes.length > 0) {
      return downloadDecks(codes, { concurrency, forceRefresh, onProgress });
    }

    const candidates = catalogUrl
      ? [new URL(catalogUrl, baseUrl).href]
      : [
          new URL('./decks/catalog.json', baseUrl).href,
          new URL('./catalog.json', baseUrl).href,
        ];

    let catalogData = null;
    let lastErr = null;

    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          cache: forceRefresh ? 'reload' : 'no-cache',
          credentials: 'same-origin',
        });
        if (!isCacheableJsonResponse(res)) {
          lastErr = new Error(`Catalog fetch ${url} returned HTTP ${res.status}`);
          continue;
        }
        catalogData = await res.json();
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!catalogData) {
      throw lastErr || new Error('Unable to load deck catalog');
    }

    const deckUrls = parseCatalogDecks(catalogData, baseUrl);
    return downloadDecks(deckUrls, { concurrency, forceRefresh, onProgress });
  }

  /**
   * Remove one cached deck from `lonter-decks-v1`.
   */
  async function removeDeck(codeOrUrl) {
    const canonicalUrl = resolveDeckUrl(codeOrUrl, baseUrl);
    if (!cacheSupported) return false;
    const deckCache = await caches.open(DECK_CACHE_NAME);
    const deleted = await deckCache.delete(canonicalUrl);
    await refreshOfflineStatus();
    return deleted;
  }

  /**
   * Clear all downloaded decks (does not remove app shell cache).
   */
  async function clearDeckCache() {
    if (!cacheSupported) return false;
    const deleted = await caches.delete(DECK_CACHE_NAME);
    await refreshOfflineStatus();
    return deleted;
  }

  /**
   * Safe wrapper for navigator.storage.estimate().
   */
  async function getStorageEstimate() {
    try {
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        return {
          usage: est.usage ?? 0,
          quota: est.quota ?? 0,
          percent: est.quota ? Math.round(((est.usage ?? 0) / est.quota) * 1000) / 10 : 0,
        };
      }
    } catch {
      // Ignore unsupported environments
    }
    return null;
  }

  /**
   * Optional zero-boilerplate DOM binder for install / update / offline controls.
   */
  function bindInstallUI(elements = {}) {
    const { installButton, updateButton, statusBadge, iosHint, onInstallUnavailable } = elements;
    const unbindFns = [];

    if (installButton) {
      const onClick = async () => {
        const handled = await promptInstall();
        if (!handled) {
          if (typeof onInstallUnavailable === 'function') {
            onInstallUnavailable(state);
          } else if (iosHint) {
            iosHint.hidden = !iosHint.hidden;
          }
        }
      };
      installButton.addEventListener('click', onClick);
      unbindFns.push(() => installButton.removeEventListener('click', onClick));
    }

    if (updateButton) {
      const onClick = () => {
        applyUpdate();
      };
      updateButton.addEventListener('click', onClick);
      unbindFns.push(() => updateButton.removeEventListener('click', onClick));
    }

    const unsubscribe = subscribe((s) => {
      if (installButton) {
        const showInstall = !s.isInstalled && (s.canPromptInstall || s.needsManualInstallGuide);
        installButton.hidden = !showInstall;
        installButton.dataset.installMethod = s.installMethod;
      }

      if (updateButton) {
        updateButton.hidden = !s.updateAvailable;
      }

      if (iosHint) {
        iosHint.textContent = s.installInstructions;
        if (!s.needsManualInstallGuide) {
          iosHint.hidden = true;
        }
      }

      if (statusBadge) {
        statusBadge.dataset.online = String(s.isOnline);
        statusBadge.dataset.shellReady = String(s.shellReady);
        statusBadge.dataset.cachedDecks = String(s.cachedDeckCount);

        if (s.downloading && s.downloadProgress) {
          statusBadge.textContent = `Downloading ${s.downloadProgress.completed}/${s.downloadProgress.total}`;
        } else if (!s.isOnline) {
          statusBadge.textContent = s.shellReady
            ? `Offline · ${s.cachedDeckCount} deck${s.cachedDeckCount === 1 ? '' : 's'} saved`
            : 'Offline';
        } else if (s.shellReady) {
          statusBadge.textContent =
            s.cachedDeckCount > 0
              ? `Ready offline · ${s.cachedDeckCount} deck${s.cachedDeckCount === 1 ? '' : 's'}`
              : 'Ready offline';
        } else {
          statusBadge.textContent = 'Online';
        }
      }
    });

    return () => {
      unsubscribe();
      for (const fn of unbindFns) fn();
    };
  }

  function destroy() {
    for (const fn of cleanupFns.splice(0)) {
      try {
        fn();
      } catch {
        // Ignore cleanup errors
      }
    }
    listeners.clear();
    inFlightDownloads.clear();
    initialized = false;
  }

  return {
    init,
    destroy,
    getState,
    subscribe,
    promptInstall,
    triggerInstallPrompt,
    checkForUpdate,
    applyUpdate,
    waitForControl,
    refreshOfflineStatus,
    isDeckCached,
    downloadDeck,
    downloadDecks,
    downloadAllDecks,
    removeDeck,
    clearDeckCache,
    getStorageEstimate,
    bindInstallUI,
  };
}

// Default shared singleton for straightforward integration in src/main.js
let defaultController = null;

function getDefaultController(options) {
  if (!defaultController) {
    defaultController = createInstallController(options);
  }
  return defaultController;
}

export function initInstall(options) {
  return getDefaultController(options).init();
}

export function getInstallState() {
  return getDefaultController().getState();
}

export function subscribeInstall(listener, opts) {
  return getDefaultController().subscribe(listener, opts);
}

export function promptInstall() {
  return getDefaultController().promptInstall();
}

export function triggerInstallPrompt() {
  return getDefaultController().triggerInstallPrompt();
}

export function checkForAppUpdate() {
  return getDefaultController().checkForUpdate();
}

export function applyAppUpdate() {
  return getDefaultController().applyUpdate();
}

export function waitForServiceWorkerControl(timeoutMs) {
  return getDefaultController().waitForControl(timeoutMs);
}

export function refreshOfflineStatus() {
  return getDefaultController().refreshOfflineStatus();
}

export function isDeckCached(codeOrUrl) {
  return getDefaultController().isDeckCached(codeOrUrl);
}

export function downloadDeck(codeOrUrl, opts) {
  return getDefaultController().downloadDeck(codeOrUrl, opts);
}

export function downloadDecks(items, opts) {
  return getDefaultController().downloadDecks(items, opts);
}

export function downloadAllDecks(opts) {
  return getDefaultController().downloadAllDecks(opts);
}

export function removeDeck(codeOrUrl) {
  return getDefaultController().removeDeck(codeOrUrl);
}

export function clearDeckCache() {
  return getDefaultController().clearDeckCache();
}

export function getStorageEstimate() {
  return getDefaultController().getStorageEstimate();
}

export function bindInstallUI(elements) {
  return getDefaultController().bindInstallUI(elements);
}

// Compatibility aliases matching src/main.js naming
export const registerServiceWorker = initInstall;
export const isOfflineDeckAvailable = isDeckCached;
export const saveDeckOffline = downloadDeck;
