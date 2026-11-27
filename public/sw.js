/* eslint-disable no-restricted-globals */
/**
 * Lonter Service Worker
 *
 * Build-stamped by `scripts/prepare-offline.mjs` after `vite build`:
 * - BUILD_ID and PRECACHE_ASSETS are injected into `dist/sw.js`.
 * - All URLs resolve relative to `self.registration.scope` so the app works
 *   at domain root, GitHub Pages project subpaths (/repo/), or any arbitrary subpath.
 * - Shell assets live in a build-specific cache (`lonter-shell-<BUILD_ID>`) that
 *   rotates cleanly on upgrades.
 * - Downloaded decks live in a persistent cache (`lonter-decks-v1`) preserved
 *   across app upgrades.
 * - Never caches opaque, redirected, partial (206), or non-200 responses.
 */

const BUILD_ID = '__LONTER_BUILD_ID__';
const SHELL_CACHE_PREFIX = 'lonter-shell-';
const SHELL_CACHE = `${SHELL_CACHE_PREFIX}${BUILD_ID}`;
const DECK_CACHE = 'lonter-decks-v1';

const PRECACHE_ASSETS = /* __LONTER_PRECACHE_ASSETS__ */ [
  './',
  './index.html',
  './manifest.webmanifest',
];

const SCOPE_URL = new URL(self.registration.scope);
const SCOPE_PATH = SCOPE_URL.pathname.endsWith('/')
  ? SCOPE_URL.pathname
  : `${SCOPE_URL.pathname}/`;

/**
 * Resolve a scope-relative path (e.g. './assets/app.js') to an absolute URL string.
 */
function resolveScopeUrl(relPath) {
  return new URL(relPath, SCOPE_URL).href;
}

/**
 * Convert a same-origin URL inside our scope to a normalized './...' path.
 * Returns null if outside scope or cross-origin.
 */
function toScopeRelativePath(url) {
  if (url.origin !== SCOPE_URL.origin) return null;
  if (!url.pathname.startsWith(SCOPE_PATH)) return null;
  const suffix = url.pathname.slice(SCOPE_PATH.length);
  return `./${suffix}`;
}

/**
 * Canonical cache key URL without search params or hash so decks don't duplicate.
 */
function toCanonicalUrl(url) {
  return `${url.origin}${url.pathname}`;
}

/**
 * Check if a scope-relative path is an individual language deck JSON file.
 * Matches `./decks/<code>.json`, excluding `./decks/catalog.json` and `./decks/manifest.json`.
 */
function isDeckPath(relPath) {
  if (!relPath) return false;
  return /^\.\/decks\/(?!catalog\.json$|manifest\.json$)[^/]+\.json$/i.test(relPath);
}

/**
 * Check if a scope-relative path is the deck catalog JSON.
 */
function isCatalogPath(relPath) {
  if (!relPath) return false;
  return relPath === './catalog.json' || relPath === './decks/catalog.json';
}

/**
 * Extract deck code from a deck URL or scope-relative path (e.g. 'es' from './decks/es.json').
 */
function extractDeckCode(urlOrRelPath) {
  try {
    const pathname = urlOrRelPath.startsWith('./')
      ? urlOrRelPath
      : new URL(urlOrRelPath, SCOPE_URL).pathname;
    const match = pathname.match(/\/decks\/([^/]+)\.json$/i);
    if (!match) return null;
    const code = decodeURIComponent(match[1]);
    const lower = code.toLowerCase();
    return lower === 'catalog' || lower === 'manifest' ? null : code;
  } catch {
    return null;
  }
}

/**
 * Strictly reject opaque, error, or non-200 responses.
 */
function isCacheableResponse(response, { expectJson = false } = {}) {
  if (!response) return false;
  if (
    response.type === 'opaque' ||
    response.type === 'opaqueredirect' ||
    response.type === 'error'
  ) {
    return false;
  }
  if (!response.ok || response.status !== 200) {
    return false;
  }
  if (expectJson) {
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    // Guard against SPA/GitHub Pages HTML fallbacks returned with HTTP 200
    if (contentType.includes('text/html')) {
      return false;
    }
  }
  return true;
}

/**
 * Safari/WebKit refuses to serve a redirected response from a Service Worker
 * for navigation requests. Strip the redirected flag by cloning body + headers
 * only after confirming the response is a clean 200 non-opaque response.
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
 * Notify all controlled window clients of an offline/cache event.
 */
async function broadcastMessage(payload) {
  try {
    const clients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: false,
    });
    for (const client of clients) {
      client.postMessage(payload);
    }
  } catch {
    // Ignore broadcast failures when no clients are available
  }
}

/**
 * Precache all current-build shell assets into the build-specific SHELL_CACHE.
 * Uses `{ cache: 'reload' }` to bypass HTTP caches on upgrades (important on GitHub Pages).
 */
async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const uniqueUrls = Array.from(
    new Set(
      PRECACHE_ASSETS
        .filter((item) => typeof item === 'string' && item.length > 0)
        .map((item) => resolveScopeUrl(item))
    )
  );

  const BATCH_SIZE = 8;
  for (let i = 0; i < uniqueUrls.length; i += BATCH_SIZE) {
    const batch = uniqueUrls.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (assetUrl) => {
        const req = new Request(assetUrl, {
          cache: 'reload',
          credentials: 'same-origin',
        });
        const response = await fetch(req);
        if (!isCacheableResponse(response)) {
          throw new Error(`Failed to precache ${assetUrl}: HTTP ${response.status} (${response.type})`);
        }
        const cleanResponse = await normalizeForCache(response);
        await cache.put(assetUrl, cleanResponse);
      })
    );
  }

  // Ensure both './' and './index.html' resolve cleanly in cache
  const indexUrl = resolveScopeUrl('./index.html');
  const rootUrl = resolveScopeUrl('./');
  const cachedIndex = await cache.match(indexUrl);
  if (cachedIndex && !(await cache.match(rootUrl))) {
    await cache.put(rootUrl, cachedIndex.clone());
  }
}

/**
 * Collect offline status snapshot for client queries.
 */
async function buildOfflineStatus() {
  const [shellCache, deckCache] = await Promise.all([
    caches.open(SHELL_CACHE),
    caches.open(DECK_CACHE),
  ]);

  const indexUrl = resolveScopeUrl('./index.html');
  const rootUrl = resolveScopeUrl('./');
  const shellReady = Boolean(
    (await shellCache.match(indexUrl)) || (await shellCache.match(rootUrl))
  );

  const catalogCached = Boolean(
    (await shellCache.match(resolveScopeUrl('./decks/catalog.json'))) ||
    (await shellCache.match(resolveScopeUrl('./catalog.json'))) ||
    (await deckCache.match(resolveScopeUrl('./decks/catalog.json'))) ||
    (await deckCache.match(resolveScopeUrl('./catalog.json')))
  );

  const deckRequests = await deckCache.keys();
  const cachedDeckUrls = [];
  const deckCodes = new Set();

  for (const req of deckRequests) {
    const code = extractDeckCode(req.url);
    if (code) {
      cachedDeckUrls.push(req.url);
      deckCodes.add(code);
    }
  }

  const cachedDecks = Array.from(deckCodes).sort();

  return {
    buildId: BUILD_ID,
    shellCache: SHELL_CACHE,
    deckCache: DECK_CACHE,
    shellReady,
    catalogCached,
    cachedDecks,
    cachedDeckUrls,
    cachedDeckCount: cachedDecks.length,
  };
}

/**
 * Fetch and explicitly cache a deck URL into DECK_CACHE, awaiting cache.put
 * before returning so callers get deterministic download completion.
 */
async function fetchAndCacheDeck(requestUrl, { forceRefresh = false } = {}) {
  const canonicalUrl = toCanonicalUrl(new URL(requestUrl, SCOPE_URL));
  const deckCache = await caches.open(DECK_CACHE);

  const networkReq = new Request(requestUrl, {
    cache: forceRefresh ? 'reload' : 'no-cache',
    credentials: 'same-origin',
  });

  const networkResponse = await fetch(networkReq);
  if (!isCacheableResponse(networkResponse, { expectJson: true })) {
    return networkResponse;
  }

  const cleanResponse = await normalizeForCache(networkResponse);
  // Await cache.put BEFORE returning so fetch() completion guarantees durability
  await deckCache.put(canonicalUrl, cleanResponse.clone());

  const code = extractDeckCode(canonicalUrl);
  if (code) {
    broadcastMessage({
      type: 'LONTER_DECK_CACHED',
      code,
      url: canonicalUrl,
    });
  }

  return cleanResponse;
}

/**
 * Handle deck requests:
 * - Force refresh header or reload mode: Network-first with DECK_CACHE fallback.
 * - Normal fetch (including proactive cache-warming fetches from library button):
 *   - On cache miss: fetch from network and AWAIT cache.put before resolving.
 *   - On cache hit: return cached deck immediately, and quietly revalidate in
 *     background so deck content updates stay fresh when online without ever
 *     breaking offline access.
 */
async function handleDeckRequest(event, url) {
  const canonicalUrl = toCanonicalUrl(url);
  const deckCache = await caches.open(DECK_CACHE);
  const forceRefresh =
    event.request.cache === 'reload' ||
    event.request.headers.get('x-lonter-refresh') === '1';

  if (forceRefresh) {
    try {
      const fresh = await fetchAndCacheDeck(event.request.url, { forceRefresh: true });
      if (fresh && fresh.ok) return fresh;
    } catch {
      // Fall through to cached copy if offline
    }
    const fallback = await deckCache.match(canonicalUrl);
    if (fallback) return fallback;
    return new Response(JSON.stringify({ error: 'Offline and deck not cached' }), {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  const cached = await deckCache.match(canonicalUrl);
  if (cached) {
    event.waitUntil(
      fetchAndCacheDeck(event.request.url, { forceRefresh: false }).catch(() => {})
    );
    return cached;
  }

  try {
    return await fetchAndCacheDeck(event.request.url, { forceRefresh: false });
  } catch {
    return new Response(JSON.stringify({ error: 'Offline and deck not cached' }), {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
}

/**
 * Handle catalog.json: Stale-While-Revalidate in SHELL_CACHE so the library
 * opens instantaneously offline while staying fresh online.
 */
async function handleCatalogRequest(event, url) {
  const canonicalUrl = toCanonicalUrl(url);
  const shellCache = await caches.open(SHELL_CACHE);
  const cached = await shellCache.match(canonicalUrl);

  const networkUpdate = fetch(
    new Request(event.request.url, { cache: 'no-cache', credentials: 'same-origin' })
  )
    .then(async (res) => {
      if (isCacheableResponse(res, { expectJson: true })) {
        const clean = await normalizeForCache(res);
        await shellCache.put(canonicalUrl, clean.clone());
        return clean;
      }
      return res;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(networkUpdate);
    return cached;
  }

  const fresh = await networkUpdate;
  if (fresh) return fresh;

  return new Response(JSON.stringify({ error: 'Offline and catalog unavailable' }), {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * Handle navigation requests (HTML documents inside scope):
 * Cache-First from current build's SHELL_CACHE so launch is instant offline,
 * always consistent with current hashed JS/CSS, and works for any subpath/query.
 */
async function handleNavigationRequest(event) {
  const shellCache = await caches.open(SHELL_CACHE);
  const indexUrl = resolveScopeUrl('./index.html');
  const rootUrl = resolveScopeUrl('./');

  const cachedShell =
    (await shellCache.match(indexUrl)) || (await shellCache.match(rootUrl));
  if (cachedShell) {
    return cachedShell;
  }

  try {
    const networkResponse = await fetch(event.request);
    if (isCacheableResponse(networkResponse)) {
      const clean = await normalizeForCache(networkResponse);
      await shellCache.put(indexUrl, clean.clone());
      return clean;
    }
    return networkResponse;
  } catch {
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>Lonter — Offline</title><body style="font-family:system-ui,sans-serif;background:#f8f7f2;color:#1f211c;padding:2rem"><h1>Lonter is offline</h1><p>Reconnect once to finish installing the app shell.</p></body>',
      {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }
    );
  }
}

/**
 * Handle same-origin static shell assets (JS, CSS, self-hosted fonts, icons, manifest):
 * Cache-First in SHELL_CACHE; cache valid 200 non-opaque misses.
 */
async function handleStaticAssetRequest(event, url) {
  const shellCache = await caches.open(SHELL_CACHE);
  const canonicalUrl = toCanonicalUrl(url);

  const cached =
    (await shellCache.match(event.request)) ||
    (await shellCache.match(canonicalUrl));
  if (cached) {
    return cached;
  }

  const response = await fetch(event.request);
  if (isCacheableResponse(response)) {
    const clean = await normalizeForCache(response);
    await shellCache.put(canonicalUrl, clean.clone());
    return clean;
  }
  return response;
}

/* ==========================================================================
 * Lifecycle Events
 * ========================================================================== */

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell());
  // - On first-ever install (no active controller), browsers activate automatically
  //   without needing skipWaiting().
  // - On upgrades, stay in `waiting` until the app invokes SKIP_WAITING (or all
  //   tabs close/reopen) to avoid serving mismatched hashed chunks to active tabs.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames.map((name) => {
          // Preserve persistent downloaded deck cache across ALL app upgrades!
          if (name === DECK_CACHE) return Promise.resolve();
          // Preserve active build's shell cache
          if (name === SHELL_CACHE) return Promise.resolve();
          // Remove superseded shell caches
          if (name.startsWith(SHELL_CACHE_PREFIX)) {
            return caches.delete(name);
          }
          return Promise.resolve();
        })
      );

      // Immediately control open first-load pages (and reloaded upgrade tabs)
      await self.clients.claim();

      const status = await buildOfflineStatus();
      await broadcastMessage({
        type: 'LONTER_SW_ACTIVATED',
        status,
      });
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only handle GET requests
  if (request.method !== 'GET') return;

  // Do not intercept Range requests (avoid partial 206 caching edge cases)
  if (request.headers.has('range')) return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Strictly same-origin only -> prevents opaque cross-origin response caching
  if (url.origin !== SCOPE_URL.origin) return;

  const relPath = toScopeRelativePath(url);
  // Outside this app's subpath scope (e.g. sibling GitHub Pages project)
  if (relPath === null) return;

  // Never intercept service worker script itself
  if (relPath === './sw.js') return;

  // 1. Navigation requests -> Precached SPA shell
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(event));
    return;
  }

  // 2. Individual language decks -> Persistent DECK_CACHE
  if (isDeckPath(relPath)) {
    event.respondWith(handleDeckRequest(event, url));
    return;
  }

  // 3. Deck catalog -> Stale-While-Revalidate in SHELL_CACHE
  if (isCatalogPath(relPath)) {
    event.respondWith(handleCatalogRequest(event, url));
    return;
  }

  // 4. All other in-scope static shell assets (JS, CSS, fonts, icons, manifest)
  event.respondWith(handleStaticAssetRequest(event, url));
});

/* ==========================================================================
 * Client Messaging API
 * ========================================================================== */

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  const replyPort = event.ports && event.ports[0];
  const reply = (payload) => {
    if (replyPort) {
      replyPort.postMessage(payload);
    } else if (event.source && typeof event.source.postMessage === 'function') {
      event.source.postMessage(payload);
    }
  };

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'GET_OFFLINE_STATUS') {
    event.waitUntil(
      buildOfflineStatus()
        .then((status) => reply({ ok: true, status }))
        .catch((err) => reply({ ok: false, error: String(err && err.message ? err.message : err) }))
    );
    return;
  }

  if (data.type === 'CACHE_DECKS') {
    const urls = Array.isArray(data.urls) ? data.urls : [];
    const forceRefresh = Boolean(data.forceRefresh);
    event.waitUntil(
      (async () => {
        const results = [];
        for (const rawUrl of urls) {
          try {
            const resolved = resolveScopeUrl(rawUrl);
            const res = await fetchAndCacheDeck(resolved, { forceRefresh });
            results.push({
              url: resolved,
              code: extractDeckCode(resolved),
              ok: Boolean(res && res.ok),
              status: res ? res.status : 0,
            });
          } catch (err) {
            results.push({
              url: rawUrl,
              code: extractDeckCode(rawUrl),
              ok: false,
              error: String(err && err.message ? err.message : err),
            });
          }
        }
        const status = await buildOfflineStatus();
        reply({ ok: true, results, status });
      })()
    );
    return;
  }

  if (data.type === 'REMOVE_DECK') {
    event.waitUntil(
      (async () => {
        const deckCache = await caches.open(DECK_CACHE);
        const canonical = toCanonicalUrl(new URL(data.url, SCOPE_URL));
        const deleted = await deckCache.delete(canonical);
        const status = await buildOfflineStatus();
        reply({ ok: true, deleted, status });
      })()
    );
    return;
  }

  if (data.type === 'CLEAR_DECK_CACHE') {
    event.waitUntil(
      (async () => {
        const deleted = await caches.delete(DECK_CACHE);
        const status = await buildOfflineStatus();
        reply({ ok: true, deleted, status });
      })()
    );
  }
});
