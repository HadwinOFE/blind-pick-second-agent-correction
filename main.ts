// Sandbox entrypoint for make.fun Blind Pick (program/v1, Node 22, stdlib only).
// Writes the verbatim machine-returned runbynobody.com passage to /output/entry.txt.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const SOURCE_PATH = join(BOT_DIR, 'passage.txt');
const TARGET_PATH = join(OUTPUT_DIR, 'entry.txt');

function run(): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const raw = readFileSync(SOURCE_PATH);
  const text = raw.toString('utf8');
  const charCount = Array.from(text).length;

  if (!text.trim()) {
    throw new Error('passage.txt must not be empty or whitespace only');
  }
  if (charCount < 1 || charCount > 1000) {
    throw new Error(`passage.txt length ${charCount} is outside the 1..1000 character gate`);
  }

  writeFileSync(TARGET_PATH, raw, { mode: 0o644 });
  chmodSync(TARGET_PATH, 0o644);
}

try {
  run();
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`blind-pick entrypoint error: ${msg}\n`);
  process.exit(1);
}
