#!/usr/bin/env node
/**
 * Lonter Post-Build Offline Asset Preparation Script
 *
 * Run after `vite build`:
 *   npm run build -> `vite build && node scripts/prepare-offline.mjs`
 *
 * Responsibilities:
 * 1. Scans `dist/` for all built shell assets (HTML, Vite hashed JS/CSS/fonts/assets,
 *    manifest, icons, and catalog.json).
 * 2. Excludes individual language decks (`./decks/<code>.json`) and auxiliary deck
 *    metadata/attribution files (`./decks/attribution/**`, `./decks/manifest.json`,
 *    `./decks/SOURCES.md`) from shell precache so decks are cached on-demand / via
 *    library download in the persistent `lonter-decks-v1` cache and preserved across
 *    app upgrades.
 * 3. Computes a deterministic content-based `BUILD_ID` (SHA-256) from the
 *    precached shell files so every changed build produces a unique shell cache
 *    and triggers an atomic service worker update.
 * 4. Stamps `BUILD_ID` and `PRECACHE_ASSETS` into `dist/sw.js` (leaving
 *    `public/sw.js` untouched).
 * 5. Emits `dist/offline-manifest.json` for diagnostics / CI verification.
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUILD_ID_PLACEHOLDER = '__LONTER_BUILD_ID__';
const PRECACHE_MARKER_REGEX =
  /const PRECACHE_ASSETS = \/\* __LONTER_PRECACHE_ASSETS__ \*\/ \[[\s\S]*?\];/;

const IGNORED_FILENAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'sw.js',
  'offline-manifest.json',
]);

/**
 * Convert an absolute file path inside `distDir` to a scope-relative POSIX path `./...`.
 */
function toRelPosixPath(distDir, absPath) {
  const rel = path.relative(distDir, absPath).split(path.sep).join('/');
  return `./${rel}`;
}

/**
 * Recursively list all files under `dir`.
 */
async function walkFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(fullPath)));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Returns true if the relative path is an individual language deck JSON
 * (`./decks/<code>.json`, excluding `./decks/catalog.json` and `./decks/manifest.json`).
 */
export function isIndividualDeckPath(relPath) {
  return /^\.\/decks\/(?!catalog\.json$|manifest\.json$)[^/]+\.json$/i.test(relPath);
}

/**
 * Determine whether a built file in `dist/` belongs in the precached app shell.
 * Inside `./decks/`, only `./decks/catalog.json` is precached; language packs,
 * build manifests, and large attribution TSV files stay out of the shell cache.
 */
export function shouldPrecacheFile(relPath) {
  const basename = path.posix.basename(relPath);
  if (IGNORED_FILENAMES.has(basename)) return false;
  if (relPath.endsWith('.map')) return false;
  if (basename.startsWith('.')) return false;
  if (relPath.startsWith('./decks/')) {
    return relPath === './decks/catalog.json';
  }
  return true;
}

/**
 * Stamp `dist/sw.js` and generate `dist/offline-manifest.json`.
 */
export async function prepareOffline(options = {}) {
  const distDir = path.resolve(
    options.distDir || process.env.DIST_DIR || path.join(process.cwd(), 'dist')
  );

  const indexPath = path.join(distDir, 'index.html');
  const swPath = path.join(distDir, 'sw.js');

  try {
    await fs.access(indexPath);
  } catch {
    throw new Error(
      `prepare-offline: Missing ${indexPath}. Run "vite build" before preparing offline assets.`
    );
  }

  try {
    await fs.access(swPath);
  } catch {
    throw new Error(
      `prepare-offline: Missing ${swPath}. Ensure "public/sw.js" exists so Vite copies it to dist/.`
    );
  }

  const allFiles = (await walkFiles(distDir)).sort((a, b) =>
    toRelPosixPath(distDir, a).localeCompare(toRelPosixPath(distDir, b))
  );

  const precacheAssets = ['./'];
  const deckAssets = [];
  const hash = createHash('sha256');

  for (const absPath of allFiles) {
    const relPath = toRelPosixPath(distDir, absPath);

    if (isIndividualDeckPath(relPath)) {
      deckAssets.push(relPath);
      continue;
    }

    if (!shouldPrecacheFile(relPath)) {
      continue;
    }

    precacheAssets.push(relPath);
    const content = await fs.readFile(absPath);
    hash.update(relPath);
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }

  const swTemplate = await fs.readFile(swPath, 'utf8');

  if (!swTemplate.includes(BUILD_ID_PLACEHOLDER)) {
    throw new Error(
      `prepare-offline: Could not find ${BUILD_ID_PLACEHOLDER} placeholder in ${swPath}.`
    );
  }
  if (!PRECACHE_MARKER_REGEX.test(swTemplate)) {
    throw new Error(
      `prepare-offline: Could not find PRECACHE_ASSETS marker in ${swPath}.`
    );
  }

  // Also include SW template itself in build hash so SW logic changes trigger upgrades
  hash.update('sw.js');
  hash.update('\0');
  hash.update(swTemplate);

  const buildId = hash.digest('hex').slice(0, 12);
  const formattedAssets = JSON.stringify(precacheAssets, null, 2);

  const stampedSw = swTemplate
    .replaceAll(BUILD_ID_PLACEHOLDER, buildId)
    .replace(
      PRECACHE_MARKER_REGEX,
      `const PRECACHE_ASSETS = /* __LONTER_PRECACHE_ASSETS__ */ ${formattedAssets};`
    );

  await fs.writeFile(swPath, stampedSw, 'utf8');

  const manifestData = {
    buildId,
    shellCacheName: `lonter-shell-${buildId}`,
    deckCacheName: 'lonter-decks-v1',
    precacheAssets,
    deckAssets,
  };

  const offlineManifestPath = path.join(distDir, 'offline-manifest.json');
  await fs.writeFile(
    offlineManifestPath,
    `${JSON.stringify(manifestData, null, 2)}\n`,
    'utf8'
  );

  return manifestData;
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const cliDistArg = process.argv[2];
  prepareOffline({ distDir: cliDistArg })
    .then((result) => {
      console.log(
        `[prepare-offline] buildId=${result.buildId} | shellCache=${result.shellCacheName} | precached=${result.precacheAssets.length} shell files | deferred=${result.deckAssets.length} decks`
      );
    })
    .catch((err) => {
      console.error(`[prepare-offline] ${err instanceof Error ? err.message : err}`);
      process.exitCode = 1;
    });
}
