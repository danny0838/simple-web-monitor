# WebMonitor

A cross-browser extension (Chromium + Firefox, Manifest V3) that monitors web page
elements for changes. Pick an element with a CSS selector or XPath, set a check
interval, and get notified via badge count, change log, or an "updated" marker.

## Features

- **Two check modes**
  - *Static*: fetches the page HTML in the background and parses it — fast, no tab
    needed, but cannot run JavaScript (SPAs / login-required pages may not work).
  - *Dynamic*: loads the page in a real browser context so JavaScript runs —
    either a temporary pinned tab per check, or a dedicated minimized window
    (configurable in Settings) that hosts a temporary tab per check.
- **Element picker**: click "Add monitor" in the popup or right-click a page and
  choose "WebMonitor: pick element", then click the element — the options editor
  opens prefilled with a unique CSS selector and XPath.
- **Actions on change** (per monitor, selectable):
  - Mark as updated — bold marker in lists + toolbar badge count
  - Write to log — timestamped entries viewable/exportable in the options page
- **Groups**: nest monitors into hierarchical groups — drag-and-drop reorder and
  reparenting in the options page, filter the monitor list by group, and
  check a whole subtree at once.
- **Scheduling**: per-monitor interval (min 30 s) plus optional random delay.
- **Import / export** monitors, groups and settings as JSON (merge or replace);
  change logs export/import separately (merge dedupes by time + monitor + content).
- **i18n**: English and Traditional Chinese.

## Project layout

```
package.json            Node package (type: module)
eslint.config.mjs       ESLint flat config
tools/                  Build tooling (Node ESM)
  shared.js             Paths, copy/walk helpers, CRC32, node --check
  icons.js              Generates src/icons/*.png (pure Node, zero deps)
  build.js              node tools/build.js [--pack]  (version sync + content bundles + zip via @zip.js/zip.js)
src/                    Extension source (loadable directly after build)
  manifest.json         Shared MV3 manifest (Firefox + Chromium)
  background.js/.html   Background entry (module; SW on Chromium, page on Firefox)
  api.mjs               Shared helpers + i18n (WM namespace via import *)
  content/<name>/       Bundle sources; index.js entry -> content/<name>.js
  offscreen.*           Hidden document hosting DOMParser for Chromium static checks
  popup.* / options.*   UI
  _locales/{en,zh_TW}/messages.json
  icons/*.png
dist/                   Packaged extensions only (gitignored)
```

## Build

```sh
npm install
npm run icons          # regenerate icons (optional, PNGs are committed)
npm run build          # sync manifest version + bundle src/content/<name>/index.js -> src/content/<name>.js
npm run pack           # -> dist/web-monitor-firefox.xpi + dist/web-monitor-chromium.zip
```

Every build first copies the `version` from `package.json` into
`src/manifest.json`, so `package.json` is the single source of truth.

There is no intermediate dist directory — `npm run pack` zips `src/`
directly (after bundling content scripts) and produces both installers
at once: `dist/web-monitor-firefox.xpi` and
`dist/web-monitor-chromium.zip` (`node tools/build.js --help` for usage).
The `content/<name>/` bundle sources are left out of the packages; only
the generated `content/<name>.js` files ship.

After `npm run build`, `src/` itself is loadable directly as an
unpacked extension.

## Load the extension

- **Chromium (148+)**: `chrome://extensions` → Developer mode → Load unpacked →
  `src/` (or install `dist/web-monitor-chromium.zip`).
- **Firefox 121+**: `about:debugging` → This Firefox → Load Temporary Add-on →
  `src/manifest.json` (or `dist/web-monitor-firefox.xpi`).

## Lint

```sh
npm run lint           # ESLint over src/ and tools/
npm run check          # lint + build + pack
```

`web-ext lint` is available as an optional extra check:
`npx web-ext lint --source-dir=src`.

## Data storage

- `storage.sync`: monitor records (`wm.m.<id>` + `wm.index`), group records
  (`wm.g.<id>` + `wm.gindex`), and `wm.settings`
- `storage.local`: change logs (`wm.logs`, capped at 2000 entries)
- `storage.session`: pending element pick (`wm.pendingPick`, 60 s TTL) and the
  dynamic loader window id (`wm.loaderWindow`)

## Caveats

- Minimum practical interval is 30 s (browser alarm limits); browsers may delay
  further under load.
- Static mode cannot execute JavaScript; pages requiring login/session may not
  return usable HTML — use Dynamic mode for those.
- Dynamic mode opens a temporary tab per check — a pinned tab, or a tab inside
  the dedicated minimized loader window (Settings → Dynamic page loading).
