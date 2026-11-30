import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {rollup} from 'rollup';
import {
  ROOT,
  SRC_DIR,
  DIST_DIR,
  parseTargets,
  copyDir,
  walkFiles,
  checkJsSyntax,
} from './shared.js';
import {createZip} from './zip.js';

const CONTENT_DIR = path.join(SRC_DIR, 'content');
const EXT_FOR = {firefox: 'xpi', chromium: 'zip'};

/**
 * content/<name>/ directories hold bundle sources (entry: index.js).
 * Only the generated content/<name>.js bundles are shipped.
 */
function isExcluded(absPath) {
  const rel = path.relative(CONTENT_DIR, absPath);
  if (rel === '' || rel.startsWith('..')) { return false; }
  if (fs.statSync(absPath).isDirectory()) { return true; }
  return rel.includes(path.sep);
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

async function buildTarget(target) {
  const outDir = path.join(DIST_DIR, target);
  fs.rmSync(outDir, {recursive: true, force: true});

  copyDir(SRC_DIR, outDir, isExcluded);

  // Verify every JS file parses.
  let ok = true;
  for (const rel of walkFiles(outDir)) {
    if (rel.endsWith('.js') || rel.endsWith('.mjs')) {
      ok = checkJsSyntax(path.join(outDir, rel)) && ok;
    }
  }
  if (!ok) {
    throw new Error(`JS syntax check failed for ${target}`);
  }

  console.log(`built dist/${target}`);
}

function packTarget(target) {
  const srcDir = path.join(DIST_DIR, target);
  const entries = walkFiles(srcDir).map((rel) => ({
    name: rel,
    data: fs.readFileSync(path.join(srcDir, rel)),
  }));
  const zip = createZip(entries);
  const outFile = path.join(DIST_DIR, `web-monitor-${target}.${EXT_FOR[target]}`);
  fs.writeFileSync(outFile, zip);
  console.log(`packed ${path.relative(ROOT, outFile)} (${entries.length} files, ${zip.length} bytes)`);
}

// node tools/build.js [firefox|chromium|all] [--pack]
const {values, positionals} = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    pack: {type: 'boolean', default: false},
    help: {type: 'boolean', short: 'h', default: false},
  },
});

if (values.help) {
  console.log(`Usage: node tools/build.js [firefox|chromium|all] [--pack] [-h|--help]

  firefox|chromium|all  build target(s) (default: all)
  --pack                also zip dist/<target>/ into dist/web-monitor-<target>.{xpi,zip}
  -h, --help            show this help`);
  process.exit(0);
}

const targets = parseTargets(positionals[0]);

await bundleContent();
for (const target of targets) {
  await buildTarget(target);
}
if (values.pack) {
  for (const target of targets) {
    packTarget(target);
  }
}
console.log(`done (${targets.join(', ')}) -> ${path.relative(ROOT, DIST_DIR)}`);
