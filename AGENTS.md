## Project Overview
- Simple Web Monitor is an open-source browser extension that monitors updates for configured web pages.

## Structure
- Node package (`"type": "module"`); extension source in `src/` (loadable directly once content bundles exist), 3rd libraries in `src/lib/`, unit + integration tests in `src/tests/` (`background.test.mjs` drives the live background via storage/messages and requires a clean profile; mocha/chai/sinon bundles in `src/tests/lib/`, excluded from packages) + `test/` (selenium runner at repo root), build tools in `tools/*.js`; `dist/` (gitignored) holds only packaged `.xpi`/`.zip`.
- Cross-browser Manifest V3: single shared `src/manifest.json` — `background` declares both `page` (Firefox event page via `background.html`) and `service_worker` + `type: module` (Chromium); each browser ignores the other's keys. `minimum_chrome_version: 148`, gecko `strict_min_version: 121.0`.
- Shared helpers: `src/api.mjs` has named exports consumed via `import * as WM` (`WM.api = browser`, `WM.i18n = {t, apply, fmtTime}`, `WM.extractFromDocument`; DOM helpers `$`/`el` and import validators `sanitizeMonitor`/`sanitizeGroup`/`sanitizeLog` also live here — page scripts destructure them, e.g. `const {t, fmtTime} = WM.i18n; const {$, el} = WM;`). Code uses the `browser` namespace on both platforms — Chromium provides it natively from Chrome 148.
- i18n via `_locales/{en,zh_TW,zh_CN}`; UI strings use `__MSG_*__` placeholders in HTML text/attributes, applied by `WM.i18n.apply`.

## Commands
- `npm run build` — `tools/build.js` writes the `package.json` version into `src/manifest.json`, bundles every `src/content/<name>/index.js` via rollup into `src/content/<name>.js` (iife, gitignored) and `node --check`s every JS/MJS file in `src/`.
- `npm run pack` — `node tools/build.js --pack`; after bundling, `src/` is zipped into both `dist/web-monitor-firefox.xpi` and `dist/web-monitor-chromium.zip` via `@zip.js/zip.js`, skipping the `content/<name>/` bundle sources. `node tools/build.js --help` shows usage.
- `npm run icons` — `tools/icons.js` regenerates `src/icons/*.png`.
- `npm run lint` — ESLint flat config (`eslint.config.mjs`); `npm test` — `test/browser-runner.js` drives a real browser via selenium-webdriver: loads `src/` unpacked, runs the mocha suite in `src/tests/test.html` (tests in `src/tests/*.test.mjs`) and mirrors results into a node-side mocha run (`-b firefox|chromium`, `-e exe-path`, `--headed`, `--incognito`, `--keep`, `-g grep`, `-v`); headless is the default; `npm run check` = lint + test + build + pack.

## Data model
- `storage.sync`: `wm.index` (id array) + `wm.m.<id>` (monitor record) + `wm.gindex` (group id array) + `wm.g.<id>` (group record) + `wm.settings` (known keys: `dynamicLoader`, `popupAutoClearUpdated`, `contentLength`, `prevLength`, `toolbarBehavior`). Per-monitor/group keys stay under the 8 KB sync per-item quota.
- `storage.local`: `wm.logs` (change log, cap 2000), `wm.trash` (soft-deleted monitor records with `deletedAt`, newest first, cap 1000 — `WM.deleteMonitor` moves records here; `restoreMonitor`/`purgeMonitor`/`emptyTrash` manage it).
- `storage.session`: `wm.pendingPick` — element picked via the picker, consumed by the options page (60 s TTL); `wm.pendingEdit` — monitor id requested for editing by the popup's log menu, consumed by the options page (60 s TTL); `wm.loaderWindow` — id of the dedicated dynamic-loader window; `wm.rateWindows` — per-group rate-limit window counters `{groupId:{windowStart,count}}`.
- Monitor record: `{id,name,url,mode:'static'|'dynamic',selectorMode:'first'|'all',selector,interval(sec),intervalRandomDelay,dynamicDelay,dynamicReadTimeout(sec,0=single attempt),actions:[{type:'mark'}|{type:'notify'}|{type:'log',message?}|{type:'post',url}|{type:'message',extensionId}],enabled,groupId,content,contentHash,lastScanned,lastUpdated,lastError,updated,createdAt}` — `content`/`contentHash`/`lastScanned`/`lastUpdated`/`lastError`/`updated` and the optional fields (`intervalRandomDelay`,`dynamicDelay`,`dynamicReadTimeout`,`groupId`) are absent (`undefined`, omitted from JSON) until set (`content: ''` is a real baseline: the element existed but had no text). `selector` encodes its type by prefix: `xpath:` → XPath, `css:` or no recognized prefix → CSS (`WM.parseSelector` resolves this).
- Group record: `{id,name,parentId,order,rateWindow,rateLimit,createdAt}` — `parentId` forms a hierarchy (cycles prevented in the options UI); monitors reference a group via `groupId` (direct membership only, no inheritance). `order`/`rateWindow`(sec)+`rateLimit`(count) are absent when unset; the both-or-neither pair rule is enforced by the options UI, and `groupRateConfig` caps the group's direct monitors only when both are > 0.
- `newMonitor`/`newGroup`/`newLog` only fill defaults (`value ?? default`); provided values pass through unvalidated — options-form validation is the gatekeeper, and imported/dirty values are treated as intentional. `id` is the exception: `String(id || '') || uid()`.

## Runtime flow
- `background.js`: a single one-shot alarm (`wm-timer`) is armed at the earliest next-check time across enabled monitors (`lastScanned + interval`, or now when never scanned), plus a `setTimeout` for dues under 30 s (browser alarm minimum granularity). It is re-armed on worker start, `storage.onChanged` monitor-key changes, and after each firing; group-key changes additionally trigger an immediate queue re-evaluation (`requestRepump`), since rate-limit edits can unblock parked checks; already-due monitors are excluded (their stale `lastScanned` would pin the alarm to ~now) and re-arm via `storage.onChanged` when their checks complete. On `storage.onChanged` only the changed monitors are re-evaluated while the existing alarm's `scheduledTime` is carried over as a candidate, preserving the global earliest; a `fireTimer.elapsed` flag dedupes accessory-timer/alarm double fires. When every enabled monitor is due, a 30 s watchdog alarm is kept so a worker restart can still recover; the alarm is cleared when no enabled monitors remain. A due-scan queues enabled monitors whose `lastScanned + interval <= now` (so checks are never lost to an event page / service worker teardown — `lastScanned` is only written when a check completes).
- Checks are serialized through an insertion-ordered `Set` queue (FIFO + de-dup; `wm:checkNow` and the due-scan skip ids already queued). The pump gates each check through a per-group fixed-window rate limiter (counters persisted in `storage.session` under `wm.rateWindows` and cached in memory; over-budget ids go to the queue tail, and once every queued id has been denied the pump exits and arms a `setTimeout` for the soonest window's end — clamped to `0x7fffffff` — which any `enqueueCheck` clears to re-pump immediately). Static mode: `fetch` + `DOMParser` + `extractFromDocument`. Dynamic mode (`settings.dynamicLoader`, options Settings tab): `'tab'` (default) opens a pinned background tab per check and closes it after reading; `'window'` keeps one dedicated window — created with `state:'minimized'` on `src/loader.html` and persisted via `wm.loaderWindow` — and each check opens a temporary inactive tab inside it, reads, then closes the tab.
- Static mode on Chromium: the service worker has no DOM, so `staticRead` detects missing `DOMParser` and delegates parsing to `src/offscreen.html`/`offscreen.js` via `chrome.offscreen` (`reasons:['DOM_PARSER']`, `offscreen` permission) + `runtime.sendMessage({type:'wm:parseHTML'})`; Firefox uses `DOMParser` directly in the event page.
- Change detection: cyrb53 hash of normalized `textContent`; stored `content` is the baseline (`content == null` means "not read yet"), and a missing `contentHash` is recomputed from it before comparing. The first successful check only sets the baseline (`content`, `contentHash`, `lastUpdated`).
- Actions: `background.js` dispatches all actions in a single loop — each `mark` action → set `updated=true` (bold UI + badge count of updated monitors); each `notify` action → a `notifications.create` basic notification (id = monitor id, so repeat updates replace the previous one); clicking a notification opens the monitor's page (`notifications.onClicked` resolves the id back to the monitor); each `log` action → one entry in `wm.logs` carrying that action's optional `message`; each `post` action → fire-and-forget `fetch` POST with the same update payload as JSON; each `message` action → fire-and-forget `runtime.sendMessage(extensionId, {cmd:'wm:update',time,monitorId,name,url,content,prev})` to the target extension (which must list this extension in its `externally_connectable`; failures are logged, not fatal). The options editor renders actions as an editable list (add/remove rows; `log` rows get a message input, `post` rows a required URL input, `message` rows a required extension-id input) and tolerates unknown `type`s: they remain selectable under their raw name and round-trip losslessly via a hidden `.action-data` JSON field (known types rebuild `{type}` fresh on save, so stale params never leak across a type switch).
- Messages: `wm:test` (dry-run read), `wm:checkNow` (`id` accepts a monitor id or an array of ids; runs even for disabled monitors — `enabled` only gates scheduling), `wm:elementPicked` (picker result), `wm:parseHTML` (SW → offscreen document). The `updated` flag is toggled via the editor's "Show as updated" checkbox; opening a monitor's page clears it only from the popup and only when `wm.settings.popupAutoClearUpdated` is on (default on, opt-out).
- Picker flow: popup "Add monitor" button or the context-menu item (`contextMenus` permission; `browser.contextMenus`, id `wm-pick-element`, created on install/startup) injects `content/picker.js` via `WM.injectPicker(tabId)`; the background stores the pick as `wm.pendingPick` in `storage.session` and opens the options page, which opens a new prefilled monitor editor (selector always; URL always, name when empty) stacked on any editor already open.
- Toolbar action: `wm.settings.toolbarBehavior` (`'monitors'` default | `'logs'` | `'options'`) is applied by the background via `action.setPopup` — `'options'` disables the popup so `action.onClicked` opens the options page; the other modes share `popup.html`, which renders either the updated-monitor list (rows shown at open or since stay listed until the popup closes or the monitor is deleted, even after `updated` is cleared) or a change-log quick list (latest entries; rows open the target URL and clear `updated` per `popupAutoClearUpdated`, and a hover "⋯" menu toggles `updated`, opens the monitor editor via `wm.pendingEdit`, and deletes the row's record).
- `content/picker.js` (rollup bundle of `src/content/picker/index.js`) is injected on demand via `WM.injectPicker` — there is no persistent content script.
- Options-page monitor/group editors are modal `<dialog>` clones from `<template>` appended to `document.body` (so tab switches can't hide them); a shared `dialogStack` in `options.js` detaches/restores the previous dialog via `mountDialog`/`closeDialog`, and each dialog's editing id lives in a hidden input (`#editingId`/`#editingGroupId`).
- Groups are options-page-only state: the groups tab renders the hierarchy as a tree with HTML5 drag-and-drop (reorder siblings via `order`, reparent via `parentId`), and "check now" on a group sends `wm:checkNow` for all monitors in its subtree.

## Conventions
- ES modules in `src/`: entry points stay `.js` (`background.js`, `options.js`, `popup.js`, `offscreen.js`); imported modules use `.mjs` (`api.mjs`, `content/<name>/*.mjs`). Each `src/content/<name>/` folder with an `index.js` is a bundle unit — rollup emits the gitignored `src/content/<name>.js`, which is what gets injected and shipped.
- Injected functions passed to `scripting.executeScript({func})` must be fully self-contained.
- ESLint (`eslint.config.mjs`, `@stylistic` rules): `src/lib/**` and `src/tests/lib/**` are ignored; `src/**` gets browser globals (incl. `browser`), `tools/**` gets node globals. Rare cross-file globals can be declared via `/* globals ... */` file-header comments.
- CI: `.github/workflows/test.yml` runs lint + the selenium suite on a version matrix; `.github/workflows/publish.yml` (manual `workflow_dispatch`) lints, packs, tags on `production`, and uploads to the Chrome Web Store / Edge Add-ons / Firefox Add-ons when the corresponding `vars.*`/`secrets.*` are configured.

## Coding rules
- Do not access files outside this project's root directory.
- Do not modify anything inside the `.git` directory.
- Do not modify `eslint.config.mjs` or change existing code style rules. If a change is needed, request explicit authorization (with the proposed patch) in prior.
- Do not touch files outside the scope of the task.
- Make only minimal necessary changes. Do not refactor unrelated code or change the version requirements of existing dependencies.
- Check and do necessary update for the documentations that reflects the change before ending a task.
- When creating a commit, include a `Co-Authored-By: ...` signature at the end of the commit message.

## Safety rules
- When in doubt about security, stop and ask for confirmation.

## Definition of done
- Tests pass (at least `npm run check` in general)
- The diff can be explained in one sentence
- A final report is provided (see below)

## Final report format

Provide the following information at the end of each task:

- Change summary
- Files modified
- Test results
- Risks and assumptions
- Pending items
