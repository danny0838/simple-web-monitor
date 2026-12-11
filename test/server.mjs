import fs from "fs";
import http from "http";
import path from "path";
import {fileURLToPath} from "url";

const currentFile = fileURLToPath(import.meta.url);
const fixturesDir = path.resolve(path.dirname(currentFile), "localhost");

const DEFAULT_HOST = "127.0.0.1";

function renderIndex(res) {
  const files = fs.readdirSync(fixturesDir).filter((name) => name.endsWith(".html")).sort();
  const items = files.map((name) => `  <li><a href="${encodeURIComponent(name)}">${name}</a></li>`).join("\n");
  res.writeHead(200, {"content-type": "text/html; charset=utf-8"});
  res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Web Monitor test fixtures</title>
</head>
<body>
  <ul>
${items}
  </ul>
</body>
</html>
`);
}

/**
 * Serve test/localhost/*.html over http so tab-based tests (dynamic and live
 * modes) get a real web page — the extension cannot inject into its own pages,
 * and Firefox refuses data: URLs in tabs.
 * @param {object} [opts]
 * @param {number} [opts.port] 0 lets the OS pick a free port
 * @param {string} [opts.host]
 * @returns {Promise<{server: http.Server, port: number, base: string, close: () => Promise<void>}>}
 */
function startFixtureServer({port = 0, host = DEFAULT_HOST} = {}) {
  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, `http://${host}`).pathname);
    } catch {
      res.writeHead(400);
      res.end("bad request");
      return;
    }
    const name = path.basename(pathname);
    if (!name) {
      renderIndex(res);
      return;
    }
    const file = path.join(fixturesDir, name);
    if (!name.endsWith(".html") || !fs.existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, {"content-type": "text/html; charset=utf-8", "cache-control": "no-store"});
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.removeListener("error", onError);
      const {port: boundPort} = server.address();
      resolve({
        server,
        port: boundPort,
        base: `http://${host}:${boundPort}/`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

export {
  startFixtureServer,
  fixturesDir,
};
