## Project Overview
- WebMonitor is an open-source browser extension that monitors updates for configured web pages.

## Structure
- Node package (`"type": "module"`); extension source in `src/`, 3rd libraries in `src/lib/` build tools in `tools/*.js`, output in `dist/` (gitignored). After `npm run build`, `src/` itself is loadable as an unpacked extension (content bundles are generated in place).
- Cross-browser Manifest V3: single shared `src/manifest.json` — `background` declares both `page` (Firefox event page via `background.html`) and `service_worker` + `type: module` (Chromium); each browser ignores the other's keys. `minimum_chrome_version: 148`, gecko `strict_min_version: 121.0`.
- Shared helpers: `src/api.mjs` has named exports consumed via `import * as WM` (`WM.api = browser`, `WM.i18n = {t, applyI18n, fmtTime}`). Code uses the `browser` namespace on both platforms — Chromium provides it natively from Chrome 148.
- i18n via `_locales/{en,zh_TW}`; UI strings use `__MSG_*__` placeholders in HTML text/attributes, applied by `WM.i18n.applyI18n`.

## Commands
- `npm run build` / `build:firefox` / `build:chromium` — `tools/build.js` first bundles every `src/content/<name>/index.js` via rollup into `src/content/<name>.js` (iife, gitignored), then copies `src/` to `dist/<target>/` (content bundle source dirs excluded) and `node --check`s every JS/MJS file.
- `npm run pack` / `pack:firefox` / `pack:chromium` — `node tools/build.js [target] --pack`; after building, `dist/<target>/` is zipped into `dist/web-monitor-<target>.{xpi,zip}` (Firefox→xpi, Chromium→zip) via `tools/zip.js` (deflate, zero deps). `node tools/build.js --help` shows usage.
- `npm run icons` — `tools/icons.js` regenerates `src/icons/*.png`.
- `npm run lint` — ESLint flat config (`eslint.config.mjs`); `npm run check` = lint + build + pack.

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
- `content/picker.js` (rollup bundle of `src/content/picker/index.js`) is injected on demand via `scripting.executeScript({files:['content/picker.js']})` — there is no persistent content script.

## Conventions
- ES modules in `src/`: entry points stay `.js` (`background.js`, `options.js`, `popup.js`); imported modules use `.mjs` (`api.mjs`, `content/<name>/*.mjs`). Each `src/content/<name>/` folder with an `index.js` is a bundle unit — rollup emits the gitignored `src/content/<name>.js`, which is what gets injected and shipped.
- Injected functions passed to `scripting.executeScript({func})` must be fully self-contained.
- ESLint (`eslint.config.mjs`, `@stylistic` rules): `src/lib/**` is ignored; `src/**` gets browser globals (incl. `browser`), `tools/**` gets node globals. Rare cross-file globals can be declared via `/* globals ... */` file-header comments.

## Coding rules
- 禁止存取本專案根目錄以外的檔案。
- 禁止修改 `.git` 目錄中的內容。
- 禁止修改本 `AGENTS.md` 檔案。如認為有需要，請每次請求明確授權（附上預計改寫的 patch）。
- 禁止修改 `eslint.config.mjs` 檔案或更動程式碼風格規範。如認為有需要，請每次請求明確授權（附上預計改寫的 patch）。
- 只做最小必要變更，不要重構無關的程式碼，不要更動既有依賴套件的版本需求。
- 不要更動超出任務範圍的檔案。
- 1 個 commit 只處理 1 件事。

## Safety rules
- 如果不確定是否安全 → 停下來確認。

## Definition of done
- 測試通過
- 差異能用一句話說明
- 有最終報告（見下方）

## Final report format

每次任務結束後，都必須提供以下內容：

- 變更概要
- 變更的檔案
- 執行的測試與結果
- 風險或前提條件
- 尚未完成的事項
