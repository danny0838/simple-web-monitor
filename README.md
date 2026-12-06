# Simple Web Monitor

Get notified the moment a web page changes — price drops, restocks, news updates, a new episode of a movie or anime, or anything else you want to watch. Pick an element, set an interval, and Simple Web Monitor does the rest.

A cross-browser extension (Chromium + Firefox, Manifest V3) that monitors web page elements for changes — open source, ad-free, and fully local.

## How it works

1. **Pick an element** — select exactly what to watch, right on the page.
2. **Set an interval** — choose how often to check.
3. **Get notified** — when it changes, however you like.

## Feature highlights

### Monitoring

- Element picker with CSS selector and XPath support
- JavaScript-rendered (dynamic) pages — load pages in a pinned tab or a dedicated window
- Per-monitor intervals or cron schedules (`cron: 0 8 * * 1`) with optional random delay
- Dynamic read timeout and retry for slow pages
- Hierarchical monitor groups with per-group rate limiting
- Templating — quickly apply settings from another monitor

### Notifications & integrations

- Toolbar badge count and "updated" markers in the list and popup
- System notifications — click to open the monitored page directly
- Change log with previous-content comparison and per-monitor filtering
- Configurable toolbar button — updated monitor list, change log list, or straight to settings
- **Webhook action** — POST the update payload as JSON to any URL
- **Extension action** — send the update payload to another extension via `runtime.sendMessage`
- Custom per-action log messages

### Privacy & data

- Fully local — no account, no telemetry, no server
- Settings, monitors, and logs import/export as JSON
- Syncs via the browser's built-in storage sync

## FAQ

**Does it work on pages that require login?**
Yes — static-mode checks reuse your browser session (`credentials: 'include'`), so pages you're already signed in to can be monitored.

**Does it work on single-page apps?**
Use dynamic mode: the page is loaded fresh in a background tab or window for each check, so client-side rendered content is captured.

**Does it run when the browser is closed?**
No — checks are scheduled with browser alarms and only run while the browser is running. When the browser restarts, any monitors that came due while it was closed fire their alarms and get checked.

**Will it work with CAPTCHAs or other bot protection (JS challenges, image puzzles, fingerprinting, etc.)?**
It depends on the mode. Dynamic mode loads the page in a real browser tab, so passive JavaScript challenges usually resolve on their own — give it a longer read timeout if needed. Static mode is a plain `fetch` and cannot solve challenges at all. Interactive challenges (CAPTCHA, image puzzles, "verify you are human" widgets) will block either mode. Use random delay and group rate limiting to keep request rates low and avoid tripping protection in the first place.

**Which platforms are supported?**
Chromium-based (Chrome, Edge, ...) and Firefox-based (Firefox, Tor, ...) for the desktop, via a single shared Manifest V3 build.

## Development

1. Clone the source repository or download the source code archive.
2. Install Node.js.
3. Run `npm ci` to install dependencies.
4. Run `npm run build` to sync metadata and bundle content scripts.
5. Open the browser and load `src` (or inner `manifest.json` for Firefox) as a temporary browser extension.

More commands:
1. `npm run test` to perform unit tests. (See `npm run test -- --help` for details)
2. `npm run lint` to lint the code, and `npm run lint -- --fix` for auto fixation.
