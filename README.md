# WebMonitor

A cross-browser extension (Chromium + Firefox, Manifest V3) that monitors web page
elements for changes. Pick an element with a CSS selector or XPath, set a check
interval, and get notified via badge count, change log, or an "updated" marker.

## Features

- **Two check modes**
  - *Static*: fetches the page HTML in the background and parses it — fast, no tab
    needed, but cannot run JavaScript (SPAs / login-required pages may not work).
  - *Dynamic*: opens a temporary pinned tab, waits for the page plus a configurable
    delay, reads the element, then closes the tab.
- **Element picker**: click "Pick element on page" in the editor to select an
  element on the active tab; a unique CSS selector and XPath are generated.
- **Actions on change** (per monitor, selectable):
  - Mark as updated — bold marker in lists + toolbar badge count
  - Write to log — timestamped entries viewable/exportable in the options page
- **Scheduling**: per-monitor interval (min 30 s) plus optional random delay.
- **Import / export** settings as JSON (merge or replace).
- **i18n**: English and Traditional Chinese.

## Project layout

```
package.json            Node package (type: module)
eslint.config.mjs       ESLint flat config
tools/                  Build tooling (Node ESM)
  shared.js             Paths, copy/walk helpers, CRC32, node --check
  icons.js              Generates src/icons/*.png (pure Node, zero deps)
  zip.js                ZIP writer (deflate via zlib, zero deps)
  build.js              node tools/build.js [firefox|chromium|all] [--pack]
src/                    Extension source (loadable directly after build)
  manifest.json         Shared MV3 manifest (Firefox + Chromium)
  background.js/.html   Background entry (module; SW on Chromium, page on Firefox)
  api.mjs               Shared helpers + i18n (WM namespace via import *)
  content/<name>/       Bundle sources; index.js entry -> content/<name>.js
  popup.* / options.*   UI
  _locales/{en,zh_TW}/messages.json
  icons/*.png
dist/                   Build output (gitignored)
```

## Build

```sh
npm install
npm run icons          # regenerate icons (optional, PNGs are committed)
npm run build          # -> dist/firefox/ + dist/chromium/ (loadable dirs)
npm run pack           # build + -> dist/web-monitor-firefox.xpi + dist/web-monitor-chromium.zip
```

Single-target builds: `npm run build:firefox`, `npm run build:chromium`,
`npm run pack:firefox`, `npm run pack:chromium`, or
`node tools/build.js firefox [--pack]` (`--help` for usage).

`npm run build` also generates the content-script bundles in place
(`src/content/<name>.js`), so `src/` itself can be loaded directly as an
unpacked extension after building.

## Load the extension

- **Chromium (148+)**: `chrome://extensions` → Developer mode → Load unpacked →
  `dist/chromium` or `src/` (or install `dist/web-monitor-chromium.zip`).
- **Firefox 121+**: `about:debugging` → This Firefox → Load Temporary Add-on →
  `dist/firefox/manifest.json`, `src/manifest.json`, or `dist/web-monitor-firefox.xpi`.

## Lint

```sh
npm run lint           # ESLint over src/ and tools/
npm run check          # lint + build + pack
```

`web-ext lint` is available as an optional extra check:
`npx web-ext lint --source-dir=dist/firefox`.

## Data storage

- `storage.sync`: monitor records (`wm.m.<id>` + `wm.index`) and `wm.settings`
- `storage.local`: change logs (`wm.logs`, capped at 500 entries)

## Caveats

- Minimum practical interval is 30 s (browser alarm limits); browsers may delay
  further under load.
- Static mode cannot execute JavaScript; pages requiring login/session may not
  return usable HTML — use Dynamic mode for those.
- Dynamic mode briefly opens a pinned tab for each check.
