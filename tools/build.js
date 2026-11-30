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
import {createZip} from './zip.js';

const PACKAGES = {firefox: 'xpi', chromium: 'zip'};
const CONTENT_DIR = path.join(SRC_DIR, 'content');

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

function packAll() {
  const entries = walkFiles(SRC_DIR).map((rel) => ({
    name: rel,
    data: fs.readFileSync(path.join(SRC_DIR, rel)),
  }));
  fs.mkdirSync(DIST_DIR, {recursive: true});
  for (const [name, ext] of Object.entries(PACKAGES)) {
    const zip = createZip(entries);
    const outFile = path.join(DIST_DIR, `web-monitor-${name}.${ext}`);
    fs.writeFileSync(outFile, zip);
    console.log(`packed ${path.relative(ROOT, outFile)} (${entries.length} files, ${zip.length} bytes)`);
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
  -h, --help show this help`);
  process.exit(0);
}

await bundleContent();
checkSyntax();
if (values.pack) {
  packAll();
}
console.log('done');
