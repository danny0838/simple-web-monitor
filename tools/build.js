import fs from 'node:fs';
import path from 'node:path';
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

const CONTENT_DIR = path.join(SRC_DIR, 'content');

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

const targets = parseTargets(process.argv[2]);
await bundleContent();
for (const target of targets) {
  await buildTarget(target);
}
console.log(`done (${targets.join(', ')}) -> ${path.relative(ROOT, DIST_DIR)}`);
