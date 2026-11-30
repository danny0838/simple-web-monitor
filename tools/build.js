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
const PICKER_ENTRY = path.join(CONTENT_DIR, 'picker.js');
const PICKER_OUT = 'picker.js';

function isExcluded(absPath) {
  // src/content/* is build-time source only (bundled by rollup, not shipped raw)
  return absPath === CONTENT_DIR || absPath.startsWith(CONTENT_DIR + path.sep);
}

async function bundlePicker() {
  const bundle = await rollup({input: PICKER_ENTRY});
  const {output} = await bundle.generate({format: 'iife'});
  await bundle.close();
  return output[0].code;
}

async function buildTarget(target, pickerCode) {
  const outDir = path.join(DIST_DIR, target);
  fs.rmSync(outDir, {recursive: true, force: true});

  copyDir(SRC_DIR, outDir, isExcluded);

  fs.writeFileSync(path.join(outDir, PICKER_OUT), pickerCode);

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
const pickerCode = await bundlePicker();
for (const target of targets) {
  await buildTarget(target, pickerCode);
}
console.log(`done (${targets.join(', ')}) -> ${path.relative(ROOT, DIST_DIR)}`);
