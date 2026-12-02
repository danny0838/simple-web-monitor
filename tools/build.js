import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {rollup} from 'rollup';
import {
  ROOT,
  SRC_DIR,
  DIST_DIR,
  walkFiles,
  checkJsSyntax,
} from './shared.js';
import {ZipWriter, BlobWriter, BlobReader} from '@zip.js/zip.js';

const PACKAGES = {firefox: 'xpi', chromium: 'zip'};
const CONTENT_DIR = path.join(SRC_DIR, 'content');
const MANIFEST_PATH = path.join(SRC_DIR, 'manifest.json');
// content/<name>/ holds rollup inputs; only the generated content/<name>.js ships.
const PACK_EXCLUDE = /^(?:content\/[^/]+\/|tests\/)/;

/** Write package.json's version into src/manifest.json, keeping its formatting. */
function syncManifestVersion() {
  const {version} = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const text = fs.readFileSync(MANIFEST_PATH, 'utf8');
  const re = /^([ \t]*"version"[ \t]*:[ \t]*")[^"]*(")/m;
  if (!re.test(text)) {
    throw new Error('manifest.json has no "version" string field to update');
  }
  const updated = text.replace(re, `$1${version}$2`);
  if (updated === text) { return; }
  fs.writeFileSync(MANIFEST_PATH, updated);
  console.log(`manifest version -> ${version}`);
}

/** Bundle every content/<name>/index.js into src/content/<name>.js (iife). */
async function bundleContent() {
  const dirs = fs.readdirSync(CONTENT_DIR, {withFileTypes: true})
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => fs.existsSync(path.join(CONTENT_DIR, name, 'index.js')));
  for (const name of dirs) {
    const bundle = await rollup({input: path.join(CONTENT_DIR, name, 'index.js')});
    const {output} = await bundle.generate({
      format: 'iife',
      banner: '/* eslint-disable */',
    });
    await bundle.close();
    fs.writeFileSync(path.join(CONTENT_DIR, `${name}.js`), output[0].code);
    console.log(`bundled content/${name}.js`);
  }
}

function checkSyntax() {
  let ok = true;
  for (const rel of walkFiles(SRC_DIR)) {
    if (rel.endsWith('.js') || rel.endsWith('.mjs')) {
      ok = checkJsSyntax(path.join(SRC_DIR, rel)) && ok;
    }
  }
  if (!ok) {
    throw new Error('JS syntax check failed');
  }
}

async function packAll() {
  fs.mkdirSync(DIST_DIR, {recursive: true});
  for (const [name, ext] of Object.entries(PACKAGES)) {
    const writer = new ZipWriter(new BlobWriter('application/zip'));
    for (const rel of walkFiles(SRC_DIR)) {
      if (PACK_EXCLUDE.test(rel)) { continue; }
      const blob = new Blob([fs.readFileSync(path.join(SRC_DIR, rel))]);
      await writer.add(rel, new BlobReader(blob));
    }
    const blob = await writer.close();
    const outFile = path.join(DIST_DIR, `web-monitor-${name}.${ext}`);
    fs.writeFileSync(outFile, Buffer.from(await blob.arrayBuffer()));
    console.log(`packed ${path.relative(ROOT, outFile)} (${blob.size} bytes)`);
  }
}

// node tools/build.js [--pack]
const {values} = parseArgs({
  args: process.argv.slice(2),
  options: {
    pack: {type: 'boolean', default: false},
    help: {type: 'boolean', short: 'h', default: false},
  },
});

if (values.help) {
  console.log(`Usage: node tools/build.js [--pack] [-h|--help]

  --pack     bundle content scripts, then zip src/ into both
             dist/web-monitor-firefox.xpi and dist/web-monitor-chromium.zip
             (skips the content/<name>/ bundle sources)
  -h, --help show this help

Always syncs the package.json version into src/manifest.json.`);
  process.exit(0);
}

syncManifestVersion();
await bundleContent();
checkSyntax();
if (values.pack) {
  await packAll();
}
console.log('done');
