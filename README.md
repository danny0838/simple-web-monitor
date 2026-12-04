# Simple Web Monitor

## Introduction

*Simple Web Monitor* is a cross-browser extension (Chromium + Firefox, Manifest V3) that monitors web page elements for changes. Pick an element with a CSS selector or XPath, set a check interval, and get notified via badge count, an "updated" marker, a system notification, a change log, etc.

## Feature highlights

- Open source and ad-free
- Local solution—no registration required
- Unlimited number of monitors (may still be restricted by the storage quota of WebExtension)
- XPath support (in addition to CSS selector)
- JavaScript-rendered (dynamic) pages support
- Element picker support
- Monitors can be organized into hierarchical groups
- Group-based rate limiting for checks
- Templating—quickly apply settings from another monitor
- Settings and logs can be exported and imported as JSON

## Development

1. Clone the source repository or download the source code archive.
2. Install Node.js.
3. Run `npm ci` to install dependencies.
4. Run `npm run build` to sync metadata and bundle content scripts.
5. Open the browser and load `src` (or inner `manifest.json` for Firefox) as a temporary browser extension.

More commands:
1. `npm run test` to perform unit tests. (See `npm run test -- --help` for details)
2. `npm run lint` to lint the code, and `npm run lint -- --fix` for auto fixation.
