import {parseArgs} from "util";

import {startFixtureServer, fixturesDir} from "./server.mjs";

const DEFAULT_PORT = 8080;

const {values} = parseArgs({
  options: {
    port: {type: "string", short: "p", default: String(DEFAULT_PORT)},
    help: {type: "boolean", short: "h", default: false},
  },
});

if (values.help) {
  console.log(`Usage: node test/server.js [--port ${DEFAULT_PORT}] [-h|--help]

  Serves ${fixturesDir}
  over http, listing the .html fixtures at the root path. Run it standalone to
  open a fixture in a normal browser tab; test/browser-runner.js starts its own
  server on an ephemeral port instead.`);
  process.exit(0);
}

const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`Invalid --port value: ${values.port}`);
  process.exit(1);
}

let fixture;
try {
  fixture = await startFixtureServer({port});
} catch (err) {
  console.error(`Unable to listen on port ${port}: ${err.message}`);
  process.exit(1);
}

console.log(`Serving ${fixturesDir}`);
console.log(`Test fixtures available at ${fixture.base} (Ctrl+C to stop)`);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    fixture.close().then(() => process.exit(0));
  });
}
