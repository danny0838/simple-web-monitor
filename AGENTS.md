# WebMonitor Overview
This document compiles the WebMonitor project information to help quickly familiarize with the code structure, data organization, and accompanying tools.

## Project Overview
- WebMonitor is an open-source browser extension that monitors updates for configured web pages.

## Structure
- Node package (`"type": "module"`); extension source in `src/`, build tools in `tools/*.js`, output in `dist/` (gitignored).
- Cross-browser Manifest V3: Chromium uses `background.service_worker` (`manifest.chromium.json`), Firefox uses `background.scripts` event page (`manifest.firefox.json`). Both share all other code.
- API compat layer: `src/lib/api.js` exposes `WM` with `WM.api = browser ?? chrome` (promise-based in both).
- i18n via `_locales/{en,zh-TW}`; UI strings use `data-i18n*` attributes applied by `src/lib/i18n.js` (`I18N`).

## Commands
- `npm run build` / `build:firefox` / `build:chromium` — `tools/build.js` copies `src/` to `dist/<target>/` with the matching `manifest.json`, then `node --check`s every JS file.
- `npm run pack` / `pack:firefox` / `pack:chromium` — `tools/pack.js` zips `dist/<target>/` into `dist/web-monitor-<target>.{xpi,zip}` (Firefox→xpi, Chromium→zip) using `tools/zip.js` (deflate, zero deps).
- `npm run icons` — `tools/icons.js` regenerates `src/icons/*.png`.
- `npm run lint` — ESLint flat config (`eslint.config.js`); `npm run check` = lint + build + pack.

## Data model
- `storage.sync`: `wm.index` (id array) + `wm.m.<id>` (monitor record) + `wm.settings`. Per-monitor keys stay under the 8 KB sync per-item quota.
- `storage.local`: `wm.logs` (change log, cap 500).
- Monitor record: `{id,name,url,mode:'static'|'dynamic',selectorType:'css'|'xpath',selector,interval(sec,min30),intervalRandomDelay,dynamicDelay,actions:[{type:'mark'|'log'}],enabled,content,contentHash,hasBaseline,lastScanned,lastUpdated,lastError,updated,createdAt}`.

## Runtime flow
- `background.js`: one `alarms` entry per enabled monitor (`wm-<id>`, `periodInMinutes=interval/60`); reconciled on `storage.onChanged`/`onInstalled`/`onStartup`.
- Checks are serialized through a promise queue. Static mode: `fetch` + `DOMParser` + `extractFromDocument`. Dynamic mode: pinned background tab → wait `readyState=complete` → `dynamicDelay` → poll `scripting.executeScript(extractElementInPage)` → close tab.
- Change detection: cyrb53 hash of normalized `textContent`; first successful check only sets baseline (`hasBaseline`, `lastUpdated`).
- Actions: `mark` → `updated=true` (bold UI + badge count of updated monitors), `log` → entry in `wm.logs`.
- Messages: `wm:test` (dry-run read), `wm:checkNow`, `wm:markRead`, `wm:markAllRead`; picker results arrive as `wm:elementPicked` (handled by options page directly).
- `picker.js` is injected on demand via `scripting.executeScript({files:['picker.js']})` — there is no persistent content script.

## Conventions
- Classic scripts only (no ES modules in `src/`). `tools/build.js` concatenates `lib/api.js` + `background.js` into `dist/<target>/background.js` so the background works as both a Chromium service worker and a Firefox event page (no `importScripts`).
- Injected functions passed to `scripting.executeScript({func})` must be fully self-contained.
- ESLint: `src/**/*.js` gets browser globals + `WM`/`I18N`/`browser`/`chrome`/`importScripts`; `tools/**/*.js` gets node globals. `WM`/`I18N` are allow-listed in `no-unused-vars` since they exist for cross-file use.
