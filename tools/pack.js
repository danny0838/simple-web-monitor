import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DIST_DIR, ROOT, parseTargets, walkFiles } from './shared.js';
import { createZip } from './zip.js';

const EXT_FOR = { firefox: 'xpi', chromium: 'zip' };

function ensureBuilt(target) {
  // Always rebuild so packages never contain stale files.
  const res = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'build.js'), target], {
    stdio: 'inherit',
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
  return path.join(DIST_DIR, target);
}

function packTarget(target) {
  const srcDir = ensureBuilt(target);
  const files = walkFiles(srcDir);
  const entries = files.map((rel) => ({
    name: rel,
    data: fs.readFileSync(path.join(srcDir, rel)),
  }));
  const zip = createZip(entries);
  const ext = EXT_FOR[target];
  const outFile = path.join(DIST_DIR, `web-monitor-${target}.${ext}`);
  fs.writeFileSync(outFile, zip);
  console.log(`packed ${path.relative(ROOT, outFile)} (${entries.length} files, ${zip.length} bytes)`);
}

const targets = parseTargets(process.argv[2]);
for (const target of targets) {
  packTarget(target);
}
