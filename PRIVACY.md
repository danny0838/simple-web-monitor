# Privacy Policy

Simple Web Monitor does not collect, transmit, or share any user data with the developer or any third party. All configuration and monitor data stays in your browser's local storage. The extension has no telemetry, no analytics, and no accounts.

## Data stored locally

| Storage area | Contents |
|---|---|
| `storage.local` | All settings and monitors, groups, change logs, and soft-deleted monitors (trash) |
| `storage.session` | Temporary state (e.g. an in-progress element pick); cleared automatically when the browser session ends |

## Network requests

The extension only makes network requests that you explicitly configure:

- **Monitored page URLs** — fetched (static mode) or loaded in a tab/window (dynamic/live mode) on your check schedule. These requests go to the sites you chose to monitor, using your normal browser session.
- **Favicons** — monitor lists show each site's `/favicon.ico` by default, so opening the options page or popup may fetch favicons from the monitored sites. You can switch the favicon source to Google's or DuckDuckGo's icon service in Settings, or disable favicons entirely; only then is a monitored hostname sent to that third party. Nothing is uploaded.
- **Webhook URLs** — only if you add a `post` action with a target URL.
- **Extension messages** — only if you add a `message` action targeting another extension ID.

No data is ever sent to the developer or any server operated by the developer.

## Permissions and why they are needed

| Permission | Purpose |
|---|---|
| `alarms` | Schedule and re-arm periodic monitor checks |
| `storage` | Persist monitors, groups, settings, logs, and session state listed above |
| `scripting` | Inject the element picker (`content/picker.js`) into the active tab on demand |
| `contextMenus` | Provide the "Pick element" right-click menu item |
| `notifications` | Show system notifications for the `notify` action |
| `tabHide` | Firefox only: open dynamic-mode check tabs hidden (`tabs.hide`) so they do not appear in the tab strip |
| `offscreen` | Chromium only: host a hidden DOM document so fetched HTML can be parsed in the service worker (which has no DOM) |
| `<all_urls>` (host permission) | Fetch monitored page URLs and inject the picker into whatever page you are viewing |

The manifest also declares `data_collection_permissions: ["none"]`, matching this policy.
