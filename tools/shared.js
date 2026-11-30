import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SRC_DIR = path.join(ROOT, 'src');
export const DIST_DIR = path.join(ROOT, 'dist');
export const TARGETS = ['firefox', 'chromium'];

/**
 * Parse a CLI target argument into a list of build targets.
 * Accepts: firefox | chromium | all (default: all)
 */
export function parseTargets(arg) {
  if (!arg || arg === 'all') return [...TARGETS];
  if (TARGETS.includes(arg)) return [arg];
  console.error(`Unknown target "${arg}". Expected one of: ${TARGETS.join(', ')}, all`);
  process.exit(1);
}

/** Recursively copy srcDir to dstDir. `exclude` is a predicate on absolute paths. */
export function copyDir(srcDir, dstDir, exclude = () => false) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    if (exclude(srcPath)) continue;
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, dstPath, exclude);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

/** Recursively list files under dir, returning paths relative to dir with '/' separators. */
export function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, base));
    } else {
      out.push(path.relative(base, full).split(path.sep).join('/'));
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Syntax-check a JS file with `node --check`. Returns true on success. */
export function checkJsSyntax(filePath) {
  const res = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' });
  if (res.status !== 0) {
    console.error(`Syntax check failed: ${filePath}\n${res.stderr || res.stdout}`);
    return false;
  }
  return true;
}

export function fileHash(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}
