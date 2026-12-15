# Simple Web Monitor

An open-source, ad-free, fully local browser extension that monitors web page elements for changes, built for Chromium and Firefox using Manifest V3.

## How it works

1. **Pick an element** — select exactly what to watch, right on the page.
2. **Set an interval** — choose how often to check.
3. **Get notified** — when it changes, however you like.

## Feature highlights

### Monitoring

- Element picker with CSS selector and XPath support, and JSONPath for a JSON file
- JavaScript-rendered (dynamic) pages — load pages in a pinned tab, hidden tab, or a dedicated window
- Live mode — keeps a background tab open on the page and re-reads its current content every interval, without reloading
- Per-monitor intervals or cron schedules (`cron: 0 8 * * 1`) with optional random delay
- Dynamic read timeout and retry for slow pages
- Hierarchical monitor groups with per-group rate limiting
- Templating — quickly apply settings from another monitor

### Notifications & integrations

- Toolbar badge count and "updated" markers in the list and popup
- System notifications — click to open the monitored page directly
- Change log with previous-content comparison and per-monitor filtering
- Configurable toolbar button — updated monitor list, change log list, or straight to settings
- Webhook action — POST the update payload as JSON to any URL
- Extension action — send the update payload to another extension via `runtime.sendMessage`
- Custom per-action log messages

### Privacy & data

- Fully local — no account, no telemetry, no server
- Settings and data (monitors, groups, logs, and trash) can be import/export as JSON — choose which parts to include when exporting

## FAQ

### Does it work on pages that require login?

Yes — static-mode checks reuse your browser session (`credentials: 'include'`), so pages you're already signed in to can be monitored.

### Does it work on single-page apps?

Use dynamic mode. The page is loaded fresh in a background tab or window for each check, so client-side rendered content is captured. If the page updates itself (a dashboard, a live score, a feed), use live mode instead: the tab stays open and each check reads whatever it currently shows, so nothing is reloaded.

### Does it run when the browser is closed?

No. Checks are scheduled using browser alarms and only run while the browser is running. When the browser restarts, overdue monitors will be queued for checking.

### Will it work with CAPTCHAs or other bot protection (JS challenges, image puzzles, fingerprinting, etc.)?

It depends on the mode.

- **Dynamic mode**: Pages are loaded in a real browser tab, so passive JavaScript challenges may resolve automatically. Increase the read timeout if needed.
- **Live mode**: Same real tab, but it stays open and is never reloaded, so a solved challenge stays solved.
- **Static mode**: Uses plain `fetch` and cannot solve JavaScript challenges.
- **Interactive challenges**: CAPTCHAs, image puzzles, and "verify you are human" widgets will block every mode.

Use random delays and group rate limiting to reduce request frequency and avoid triggering bot protection in the first place.

## Development

1. Clone the source repository or download the source code archive.
2. Install Node.js.
3. Run `npm ci` to install dependencies.
4. Run `npm run build` to sync metadata and bundle content scripts.
5. Open the browser and load `src` (or the inner `manifest.json` for Firefox) as a temporary browser extension.

Additional commands:

- `npm run test` — run unit and integration tests. See `npm run test -- --help` for details.
- `npm run lint` — lint the code.
- `npm run lint -- --fix` — automatically fix lint issues.
- `npm run fixtures` — serve the test fixture pages (`test/localhost/*.html`) over http so one can be opened in a normal browser tab.
