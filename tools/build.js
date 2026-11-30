import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {rollup} from 'rollup';
import {
  ROOT,
  SRC_DIR,
  DIST_DIR,
  parseTargets,
  walkFiles,
  checkJsSyntax,
} from './shared.js';
import {createZip} from './zip.js';

const EXT_FOR = {firefox: 'xpi', chromium: 'zip'};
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

function packTarget(target) {
  const entries = walkFiles(SRC_DIR).map((rel) => ({
    name: rel,
    data: fs.readFileSync(path.join(SRC_DIR, rel)),
  }));
  const zip = createZip(entries);
  const outFile = path.join(DIST_DIR, `web-monitor-${target}.${EXT_FOR[target]}`);
  fs.mkdirSync(DIST_DIR, {recursive: true});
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

  firefox|chromium|all  pack target(s) with --pack (default: all)
  --pack                bundle content scripts, then zip src/ into
                        dist/web-monitor-<target>.{xpi,zip}
  -h, --help            show this help`);
  process.exit(0);
}

const targets = parseTargets(positionals[0]);

await bundleContent();
checkSyntax();
if (values.pack) {
  for (const target of targets) {
    packTarget(target);
  }
}
console.log('done');
